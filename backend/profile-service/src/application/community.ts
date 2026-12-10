import {
  badRequest,
  conflict,
  forbidden,
  hasRole,
  notFound,
  skipOf,
  type AuthUser,
  type PageQuery,
} from '@mirona/shared';
import { assertCanManage, money } from '../domain/profile';
import type { Prisma } from '../db';
import type { ProfileDeps } from './deps';
import { publishProfile, withProfileEvent } from './profiles';

// --- salon members: the salon invites a barber, the barber accepts ---

export async function inviteBarber(deps: ProfileDeps, user: AuthUser, salonId: string, barberId: string) {
  const salon = await deps.db.profile.findUnique({ where: { id: salonId } });
  assertCanManage(user, salon);
  if (salon!.type !== 'salon') throw badRequest('Only a salon can invite barbers');
  const barber = await deps.db.profile.findUnique({ where: { id: barberId } });
  if (!barber || barber.type !== 'barber' || barber.status !== 'active') throw notFound('Barber profile');
  const existing = await deps.db.membership.findUnique({
    where: { salonId_barberId: { salonId, barberId } },
  });
  if (existing)
    throw conflict(
      existing.status === 'active' ? 'This barber already works here' : 'Already invited',
      'MEMBERSHIP_EXISTS',
    );
  return deps.db.membership.create({ data: { salonId, barberId } });
}

export async function acceptInvitation(deps: ProfileDeps, user: AuthUser, salonId: string, barberId: string) {
  const barber = await deps.db.profile.findUnique({ where: { id: barberId } });
  assertCanManage(user, barber);
  const membership = await deps.db.membership.findUnique({
    where: { salonId_barberId: { salonId, barberId } },
  });
  if (!membership) throw notFound('Invitation');
  return withProfileEvent(deps, salonId, (tx) =>
    tx.membership.update({
      where: { salonId_barberId: { salonId, barberId } },
      data: { status: 'active' },
    }),
  );
}

// either side can end it
export async function removeMember(deps: ProfileDeps, user: AuthUser, salonId: string, barberId: string) {
  const [salon, barber] = await Promise.all([
    deps.db.profile.findUnique({ where: { id: salonId } }),
    deps.db.profile.findUnique({ where: { id: barberId } }),
  ]);
  const allowed = [salon, barber].some((p) => p && (p.ownerUserId === user.id || hasRole(user, 'admin')));
  if (!allowed) throw forbidden();
  await withProfileEvent(deps, salonId, async (tx) => {
    const result = await tx.membership.deleteMany({ where: { salonId, barberId } });
    if (result.count === 0) throw notFound('Membership');
  });
}

export async function listInvitations(deps: ProfileDeps, user: AuthUser) {
  return deps.db.membership.findMany({
    where: { status: 'invited', barber: { ownerUserId: user.id } },
    select: { salonId: true, barberId: true, createdAt: true, salon: { select: { name: true } } },
  });
}

// --- reviews: one per completed booking, by the client who had it ---

export async function listReviews(deps: ProfileDeps, profileId: string, page: PageQuery) {
  const where = { profileId, hidden: false };
  const [reviews, total] = await deps.db.$transaction([
    deps.db.review.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: skipOf(page),
      take: page.size,
      select: { id: true, rating: true, comment: true, authorName: true, createdAt: true },
    }),
    deps.db.review.count({ where }),
  ]);
  return { reviews, total };
}

// the summary on the profile is recomputed from the visible reviews, inside the caller's transaction
async function refreshRating(deps: ProfileDeps, profileId: string, tx: Prisma.TransactionClient) {
  const stats = await tx.review.aggregate({
    where: { profileId, hidden: false },
    _avg: { rating: true },
    _count: true,
  });
  const profile = await tx.profile.update({
    where: { id: profileId },
    data: { ratingAvg: stats._avg.rating ?? 0, ratingCount: stats._count },
  });
  await publishProfile(deps, profileId, tx);
  return { average: money(profile.ratingAvg), count: profile.ratingCount };
}

export async function addReview(
  deps: ProfileDeps,
  user: AuthUser,
  profileId: string,
  input: { bookingId: string; rating: number; comment: string | null },
) {
  const booking = await deps.db.completedBooking.findUnique({ where: { bookingId: input.bookingId } });
  if (!booking || booking.userId !== user.id) {
    throw forbidden('You can only review a booking you completed');
  }
  if (booking.barberId !== profileId && booking.salonId !== profileId) {
    throw badRequest('This booking was not with this profile', 'WRONG_PROFILE');
  }
  if (await deps.db.review.findUnique({ where: { bookingId: input.bookingId } })) {
    throw conflict('This booking has already been reviewed', 'ALREADY_REVIEWED');
  }
  const client = await deps.db.clientProfile.findUnique({ where: { userId: user.id } });
  const review = await deps.db.$transaction(async (tx) => {
    const created = await tx.review.create({
      data: {
        profileId,
        bookingId: input.bookingId,
        authorUserId: user.id,
        authorName: client?.name ?? 'Client',
        rating: input.rating,
        comment: input.comment,
      },
    });
    const summary = await refreshRating(deps, profileId, tx);
    await deps.events.publish('ReviewAdded', { profileId, rating: created.rating, ...summary }, tx);
    return created;
  });
  return {
    id: review.id,
    rating: review.rating,
    comment: review.comment,
    authorName: review.authorName,
    createdAt: review.createdAt,
  };
}

// admin moderation
export async function setReviewHidden(deps: ProfileDeps, reviewId: string, hidden: boolean) {
  const review = await deps.db.review.findUnique({ where: { id: reviewId } });
  if (!review) throw notFound('Review');
  await deps.db.$transaction(async (tx) => {
    await tx.review.update({ where: { id: reviewId }, data: { hidden } });
    await refreshRating(deps, review.profileId, tx);
  });
}

// --- client profiles ---

export async function getClientProfile(deps: ProfileDeps, user: AuthUser) {
  const profile = await deps.db.clientProfile.findUnique({ where: { userId: user.id } });
  if (!profile) throw notFound('Client profile');
  return profile;
}

export async function updateClientProfile(
  deps: ProfileDeps,
  user: AuthUser,
  input: {
    name?: string;
    phone?: string | null;
    avatarUrl?: string | null;
    preferences?: Record<string, unknown>;
  },
) {
  return deps.db.clientProfile.upsert({
    where: { userId: user.id },
    create: {
      userId: user.id,
      name: input.name ?? 'Client',
      phone: input.phone ?? null,
      avatarUrl: input.avatarUrl ?? null,
      preferences: (input.preferences ?? {}) as object,
    },
    update: { ...input, ...(input.preferences && { preferences: input.preferences as object }) },
  });
}

export async function setFavorite(deps: ProfileDeps, user: AuthUser, profileId: string, favorite: boolean) {
  const target = await deps.db.profile.findUnique({ where: { id: profileId } });
  if (favorite && (!target || target.status !== 'active')) throw notFound('Profile');
  const client = await deps.db.clientProfile.upsert({
    where: { userId: user.id },
    create: { userId: user.id, name: 'Client' },
    update: {},
  });
  const favorites = favorite
    ? [...new Set([...client.favorites, profileId])]
    : client.favorites.filter((id) => id !== profileId);
  return deps.db.clientProfile.update({ where: { userId: user.id }, data: { favorites } });
}
