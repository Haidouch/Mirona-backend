import {
  badRequest,
  conflict,
  hasRole,
  notFound,
  skipOf,
  type AuthUser,
  type PageQuery,
} from '@mirona/shared';
import type { Prisma, ProfileType } from '../db';
import {
  assertCanManage,
  assertRoleAllowsType,
  canManage,
  FULL,
  isPubliclyVisible,
  toProfileView,
  toSearchDocument,
  toServiceView,
} from '../domain/profile';
import type { ProfileDeps } from './deps';

export interface ProfileInput {
  name?: string;
  description?: string | null;
  phone?: string | null;
  website?: string | null;
  socialLinks?: Record<string, string>;
  tags?: string[];
  certifications?: string[];
  visibility?: 'public' | 'private';
  timezone?: string;
  manualConfirmation?: boolean;
  fullRefundHours?: number;
  partialRefundHours?: number;
  partialRefundPercent?: number;
}

// Tells search (and anyone else) the profile changed: the whole document travels with the event. Given the
// transaction that made the change, it reads the new state and writes the event in that same transaction.
export async function publishProfile(
  deps: ProfileDeps,
  profileId: string,
  tx: Prisma.TransactionClient = deps.db,
): Promise<void> {
  const profile = await tx.profile.findUnique({ where: { id: profileId }, include: FULL });
  if (!profile || profile.status === 'deleted') {
    await deps.events.publish('ProfileDeleted', { profileId }, tx);
    return;
  }
  await deps.events.publish('ProfileUpdated', toSearchDocument(profile), tx);
}

// Runs a change to a profile and announces its new state, atomically (transactional outbox).
export function withProfileEvent<T>(
  deps: ProfileDeps,
  profileId: string,
  change: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return deps.db.$transaction(async (tx) => {
    const result = await change(tx);
    await publishProfile(deps, profileId, tx);
    return result;
  });
}

export async function createProfile(
  deps: ProfileDeps,
  user: AuthUser,
  input: ProfileInput & { name: string; type: ProfileType; ownerUserId?: string },
) {
  assertRoleAllowsType(user, input.type);
  let ownerUserId = user.id;
  if (input.ownerUserId && input.ownerUserId !== user.id) {
    if (!hasRole(user, 'admin')) throw badRequest('Only an admin can create a profile for someone else');
    // spec 4.7: a profile must be linked to an existing user
    const [owner] = await deps.auth.get<{ id: string; status: string }[]>(
      `/internal/users?ids=${input.ownerUserId}`,
    );
    if (!owner || owner.status === 'deleted')
      throw badRequest('The owner account does not exist', 'UNKNOWN_USER');
    ownerUserId = owner.id;
  }
  if (input.type === 'barber') {
    const existing = await deps.db.profile.count({
      where: { ownerUserId, type: 'barber', status: { not: 'deleted' } },
    });
    if (existing > 0) throw conflict('This account already has a barber profile', 'PROFILE_EXISTS');
  }
  const { ownerUserId: _ignored, ...data } = input;
  const profile = await deps.db.$transaction(async (tx) => {
    const created = await tx.profile.create({ data: { ...data, ownerUserId }, include: FULL });
    await publishProfile(deps, created.id, tx);
    return created;
  });
  return toProfileView(profile);
}

export async function getProfile(deps: ProfileDeps, id: string, viewer: AuthUser | undefined) {
  const profile = await deps.db.profile.findUnique({ where: { id }, include: FULL });
  // a private or suspended profile only exists for its owner and admins
  if (
    !profile ||
    profile.status === 'deleted' ||
    (!isPubliclyVisible(profile) && !canManage(viewer, profile))
  ) {
    throw notFound('Profile');
  }
  const [barbers, salons] = await Promise.all([
    deps.db.membership.findMany({
      where: { salonId: id, status: 'active', barber: { status: 'active' } },
      select: { barber: { select: { id: true, name: true } } },
    }),
    deps.db.membership.findMany({
      where: { barberId: id, status: 'active', salon: { status: 'active' } },
      select: { salon: { select: { id: true, name: true } } },
    }),
  ]);
  return {
    ...toProfileView(profile),
    barbers: barbers.map((member) => member.barber),
    salons: salons.map((member) => member.salon),
  };
}

export async function updateProfile(deps: ProfileDeps, user: AuthUser, id: string, input: ProfileInput) {
  assertCanManage(user, await deps.db.profile.findUnique({ where: { id } }));
  const profile = await withProfileEvent(deps, id, (tx) =>
    tx.profile.update({ where: { id }, data: input, include: FULL }),
  );
  return toProfileView(profile);
}

export async function deleteProfile(deps: ProfileDeps, user: AuthUser, id: string) {
  assertCanManage(user, await deps.db.profile.findUnique({ where: { id } }));
  await withProfileEvent(deps, id, async (tx) => {
    await tx.profile.update({ where: { id }, data: { status: 'deleted' } });
    await tx.membership.deleteMany({ where: { OR: [{ salonId: id }, { barberId: id }] } });
  });
}

// admins: promote in search, or take a profile down
export async function moderateProfile(
  deps: ProfileDeps,
  id: string,
  input: { sponsored?: boolean; status?: 'active' | 'suspended' },
) {
  const profile = await deps.db.profile.findUnique({ where: { id } });
  if (!profile || profile.status === 'deleted') throw notFound('Profile');
  const updated = await withProfileEvent(deps, id, (tx) =>
    tx.profile.update({ where: { id }, data: input, include: FULL }),
  );
  return toProfileView(updated);
}

export interface ProfileFilter {
  type?: ProfileType;
  q?: string;
  tags?: string[];
  city?: string;
  lat?: number;
  lon?: number;
  radiusKm: number;
  mine?: boolean;
}

// Simple listing (by owner, type, tags, distance). Rich search lives in search-service.
export async function listProfiles(
  deps: ProfileDeps,
  filter: ProfileFilter,
  page: PageQuery,
  viewer?: AuthUser,
) {
  let nearbyIds: string[] | undefined;
  if (filter.lat !== undefined && filter.lon !== undefined) {
    // great-circle distance (haversine) in kilometres
    const rows = await deps.db.$queryRaw<{ profile_id: string }[]>`
      SELECT DISTINCT profile_id FROM locations
      WHERE 6371 * 2 * asin(sqrt(
        power(sin(radians(lat - ${filter.lat}) / 2), 2) +
        cos(radians(${filter.lat})) * cos(radians(lat)) * power(sin(radians(lon - ${filter.lon}) / 2), 2)
      )) <= ${filter.radiusKm}`;
    nearbyIds = rows.map((row) => row.profile_id);
  }
  const where: Prisma.ProfileWhereInput = {
    // "mine": the owner's own profiles, including private or suspended ones
    ...(filter.mine && viewer
      ? { ownerUserId: viewer.id, status: { not: 'deleted' } }
      : { status: 'active', visibility: 'public' }),
    ...(filter.type && { type: filter.type }),
    ...(filter.q && { name: { contains: filter.q, mode: 'insensitive' } }),
    ...(filter.tags?.length && { tags: { hasSome: filter.tags } }),
    ...(filter.city && { locations: { some: { city: { equals: filter.city, mode: 'insensitive' } } } }),
    ...(nearbyIds && { id: { in: nearbyIds } }),
  };
  const [profiles, total] = await deps.db.$transaction([
    deps.db.profile.findMany({
      where,
      include: FULL,
      orderBy: [{ sponsored: 'desc' }, { ratingAvg: 'desc' }, { name: 'asc' }],
      skip: skipOf(page),
      take: page.size,
    }),
    deps.db.profile.count({ where }),
  ]);
  return { profiles: profiles.map(toProfileView), total };
}

// --- internal: what booking and schedule need about a service ---

export async function internalServiceInfo(deps: ProfileDeps, serviceId: string) {
  const service = await deps.db.serviceOffering.findUnique({
    where: { id: serviceId },
    include: { profile: true },
  });
  if (!service || !service.active || service.profile.status !== 'active') throw notFound('Service');
  const profile = service.profile;
  // a salon's service can be performed by any of its active barbers
  const barberIds =
    profile.type === 'barber'
      ? [profile.id]
      : (
          await deps.db.membership.findMany({
            where: { salonId: profile.id, status: 'active' },
            select: { barberId: true },
          })
        ).map((m) => m.barberId);
  return {
    service: toServiceView(service),
    profile: {
      id: profile.id,
      type: profile.type,
      ownerUserId: profile.ownerUserId,
      name: profile.name,
      timezone: profile.timezone,
      bookingRules: {
        manualConfirmation: profile.manualConfirmation,
        fullRefundHours: profile.fullRefundHours,
        partialRefundHours: profile.partialRefundHours,
        partialRefundPercent: profile.partialRefundPercent,
      },
    },
    barberIds,
  };
}

export async function internalProfile(deps: ProfileDeps, id: string) {
  const profile = await deps.db.profile.findUnique({ where: { id }, include: FULL });
  if (!profile || profile.status === 'deleted') throw notFound('Profile');
  const salons = await deps.db.membership.findMany({
    where: { barberId: id, status: 'active' },
    select: { salonId: true },
  });
  return { ...toProfileView(profile), salonIds: salons.map((s) => s.salonId) };
}

// search-service rebuilds its index from this (POST /search/reindex)
export async function internalSearchDocuments(deps: ProfileDeps, page: PageQuery) {
  const where: Prisma.ProfileWhereInput = { status: { not: 'deleted' } };
  const [profiles, total] = await deps.db.$transaction([
    deps.db.profile.findMany({
      where,
      include: FULL,
      orderBy: { createdAt: 'asc' },
      skip: skipOf(page),
      take: page.size,
    }),
    deps.db.profile.count({ where }),
  ]);
  return { documents: profiles.map(toSearchDocument), total };
}
