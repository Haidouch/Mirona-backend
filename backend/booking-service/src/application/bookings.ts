import { randomUUID } from 'node:crypto';
import {
  AppError,
  badRequest,
  forbidden,
  hasRole,
  notFound,
  skipOf,
  type AuthUser,
  type PageQuery,
} from '@mirona/shared';
import { Prisma, type Booking, type BookingStatus, type PaymentMode } from '../db';
import { toBookingView, toSnapshot, type Actor, type RefundPolicy } from '../domain/policy';
import type { BookingDeps } from './deps';

// the booking's audit trail, written in the transaction of the change it records
export async function history(
  db: Prisma.TransactionClient,
  bookingId: string,
  action: string,
  actorId: string | null,
  detail: object = {},
) {
  await db.bookingHistory.create({ data: { bookingId, action, actorId, detail } });
}

// Who is acting on this booking: its client, the barber/salon that hosts it, an admin, or nobody.
export async function actorFor(deps: BookingDeps, user: AuthUser, booking: Booking): Promise<Actor | null> {
  if (hasRole(user, 'admin')) return 'admin';
  if (booking.userId === user.id) return 'client';
  for (const profileId of [booking.barberId, booking.salonId]) {
    if (!profileId) continue;
    const profile = await deps.catalog.profile(profileId).catch(() => null);
    if (profile?.ownerUserId === user.id) return 'staff';
  }
  return null;
}

export async function loadFor(deps: BookingDeps, user: AuthUser, id: string) {
  const booking = await deps.db.booking.findUnique({ where: { id } });
  if (!booking) throw notFound('Booking');
  const actor = await actorFor(deps, user, booking);
  if (!actor) throw notFound('Booking');
  return { booking, actor };
}

export interface CreateBookingInput {
  barberId: string;
  serviceId: string;
  startsAt: Date;
  paymentMode: PaymentMode;
  // block booking (spec 5.3): the same time every few weeks, paid at the salon
  recurrence?: { count: number; intervalWeeks: number };
}

const noShowWindowDays = 90;

async function cancelSilently(db: Prisma.TransactionClient, bookingIds: string[], reason: string, now: Date) {
  await db.booking.updateMany({
    where: { id: { in: bookingIds } },
    data: { status: 'cancelled', cancelReason: reason, cancelledBy: 'system', cancelledAt: now },
  });
}

// spec 6.3/6.7: validated synchronously, the slot is held, then either paid online or confirmed at once.
export async function createBooking(
  deps: BookingDeps,
  user: AuthUser,
  input: CreateBookingInput,
  idempotencyKey: string,
) {
  const existing = await deps.db.booking.findUnique({
    where: { userId_idempotencyKey: { userId: user.id, idempotencyKey } },
  });
  if (existing) return replay(deps, existing);

  const info = await deps.catalog.serviceInfo(input.serviceId);
  if (!info.barberIds.includes(input.barberId))
    throw badRequest('This barber does not offer this service', 'SERVICE_NOT_OFFERED');
  if (input.recurrence && input.paymentMode === 'online') {
    throw badRequest('Recurring bookings are paid at the salon', 'RECURRENCE_REQUIRES_AT_SALON');
  }
  if (input.paymentMode === 'at_salon') {
    const since = new Date(deps.clock().getTime() - noShowWindowDays * 86_400_000);
    const noShows = await deps.db.booking.count({
      where: { userId: user.id, status: 'no_show', startsAt: { gte: since } },
    });
    if (noShows >= deps.env.NO_SHOW_LIMIT) {
      throw new AppError(
        403,
        'PREPAYMENT_REQUIRED',
        'After missed appointments, bookings must be paid online',
      );
    }
  }

  const { service, profile } = info;
  const rules = profile.bookingRules;
  const policy: RefundPolicy = {
    fullRefundHours: rules.fullRefundHours,
    partialRefundHours: rules.partialRefundHours,
    partialRefundPercent: rules.partialRefundPercent,
  };
  const occurrences = input.recurrence
    ? Array.from(
        { length: input.recurrence.count },
        (_, i) => new Date(input.startsAt.getTime() + i * input.recurrence!.intervalWeeks * 7 * 86_400_000),
      )
    : [input.startsAt];
  const seriesId = input.recurrence ? randomUUID() : null;

  let bookings: Booking[];
  try {
    bookings = await deps.db.$transaction(
      occurrences.map((startsAt, index) =>
        deps.db.booking.create({
          data: {
            userId: user.id,
            barberId: input.barberId,
            salonId: profile.type === 'salon' ? profile.id : null,
            payeeId: profile.id,
            serviceId: service.id,
            serviceName: service.name,
            startsAt,
            endsAt: new Date(startsAt.getTime() + service.durationMins * 60_000),
            priceAmount: service.price.amount,
            priceCurrency: service.price.currency,
            paymentMode: input.paymentMode,
            policy: policy as unknown as Prisma.InputJsonValue,
            idempotencyKey: index === 0 ? idempotencyKey : `${idempotencyKey}#${index}`,
            seriesId,
          },
        }),
      ),
    );
  } catch (error) {
    // the same key sent twice at the same moment: the other request created it
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const winner = await deps.db.booking.findUniqueOrThrow({
        where: { userId_idempotencyKey: { userId: user.id, idempotencyKey } },
      });
      return replay(deps, winner);
    }
    throw error;
  }

  const first = bookings[0]!;
  // the holds taken so far, given back if a later step fails
  const held: { lockId: string; bookingId: string }[] = [];
  try {
    if (input.paymentMode === 'online') {
      const hold = await deps.scheduler.lock({
        barberId: input.barberId,
        startsAt: first.startsAt,
        durationMins: service.durationMins,
        bookingId: first.id,
        ttlMs: deps.env.PAYMENT_HOLD_MS,
      });
      held.push({ lockId: hold.lockId, bookingId: first.id });
      await deps.db.booking.update({
        where: { id: first.id },
        data: { lockId: hold.lockId, holdExpiresAt: hold.expiresAt ? new Date(hold.expiresAt) : null },
      });
      const payment = await deps.payments.createIntent({
        bookingId: first.id,
        userId: user.id,
        payeeId: profile.id,
        amount: service.price.amount,
        currency: service.price.currency,
        idempotencyKey: `booking-${first.id}`,
      });
      const booking = await deps.db.$transaction(async (tx) => {
        const updated = await tx.booking.update({ where: { id: first.id }, data: { paymentId: payment.id } });
        await history(tx, first.id, 'created', user.id, { paymentMode: 'online' });
        await deps.events.publish('BookingCreated', toSnapshot(updated), tx);
        return updated;
      });
      return {
        booking: toBookingView(booking),
        payment: { id: payment.id, clientSecret: payment.clientSecret ?? null },
      };
    }

    // at the salon: the time is reserved for good right away
    const holds = input.recurrence
      ? await deps.scheduler.lockSeries({
          barberId: input.barberId,
          startsAt: occurrences,
          durationMins: service.durationMins,
        })
      : [
          await deps.scheduler.lock({
            barberId: input.barberId,
            startsAt: first.startsAt,
            durationMins: service.durationMins,
            bookingId: first.id,
          }),
        ];
    held.push(...holds.map((hold, index) => ({ lockId: hold.lockId, bookingId: bookings[index]!.id })));
    const confirmed = [];
    for (const [index, hold] of holds.entries()) {
      const booking = bookings[index]!;
      await deps.scheduler.book(hold.lockId, booking.id);
      const updated = await deps.db.$transaction(async (tx) => {
        const saved = await tx.booking.update({
          where: { id: booking.id },
          data: rules.manualConfirmation
            ? { lockId: hold.lockId, awaitingBarber: true }
            : { lockId: hold.lockId, status: 'confirmed', confirmedAt: deps.clock() },
        });
        await history(tx, booking.id, 'created', user.id, {
          paymentMode: 'at_salon',
          awaitingBarber: rules.manualConfirmation,
        });
        await deps.events.publish('BookingCreated', toSnapshot(saved), tx);
        if (saved.status === 'confirmed')
          await deps.events.publish('BookingConfirmed', toSnapshot(saved), tx);
        return saved;
      });
      confirmed.push(updated);
    }
    return {
      booking: toBookingView(confirmed[0]!),
      series: seriesId ? confirmed.map(toBookingView) : undefined,
      payment: null,
    };
  } catch (error) {
    // nothing half-made stays behind: the bookings are cancelled and schedule-service is asked to free their
    // holds, in one transaction (the release is delivered by RabbitMQ, even if schedule-service is down now)
    await deps.db
      .$transaction(async (tx) => {
        await cancelSilently(
          tx,
          bookings.map((b) => b.id),
          error instanceof AppError ? error.code.toLowerCase() : 'error',
          deps.clock(),
        );
        for (const hold of held) {
          await deps.events.publish('SlotReleaseRequested', { ...hold, reason: 'released' }, tx);
        }
      })
      .catch((err: unknown) =>
        deps.logger.error({ err, bookingIds: bookings.map((b) => b.id) }, 'failed booking not cleaned up'),
      );
    throw error;
  }
}

async function replay(deps: BookingDeps, booking: Booking) {
  let payment = null;
  if (booking.paymentId && booking.status === 'provisional') {
    // same key: the payment service hands back the same intent and its client secret
    const intent = await deps.payments.createIntent({
      bookingId: booking.id,
      userId: booking.userId,
      payeeId: booking.payeeId,
      amount: Number(booking.priceAmount),
      currency: booking.priceCurrency,
      idempotencyKey: `booking-${booking.id}`,
    });
    payment = { id: intent.id, clientSecret: intent.clientSecret ?? null };
  }
  return { booking: toBookingView(booking), payment };
}

export async function getBooking(deps: BookingDeps, user: AuthUser, id: string) {
  const { booking } = await loadFor(deps, user, id);
  const trail = await deps.db.bookingHistory.findMany({
    where: { bookingId: id },
    orderBy: { createdAt: 'asc' },
    select: { action: true, actorId: true, detail: true, createdAt: true },
  });
  return { ...toBookingView(booking), history: trail };
}

export interface BookingFilter {
  userId?: string;
  barberId?: string;
  salonId?: string;
  status?: BookingStatus;
  from?: Date;
  to?: Date;
}

// Clients see their own bookings; a barber or salon sees its agenda; admins see everything.
export async function listBookings(
  deps: BookingDeps,
  user: AuthUser,
  filter: BookingFilter,
  page: PageQuery,
) {
  const where: Prisma.BookingWhereInput = {
    ...(filter.status && { status: filter.status }),
    ...((filter.from || filter.to) && {
      startsAt: { ...(filter.from && { gte: filter.from }), ...(filter.to && { lt: filter.to }) },
    }),
  };
  if (hasRole(user, 'admin')) {
    Object.assign(
      where,
      filter.userId && { userId: filter.userId },
      filter.barberId && { barberId: filter.barberId },
      filter.salonId && { salonId: filter.salonId },
    );
  } else if (filter.barberId || filter.salonId) {
    const profileId = (filter.barberId ?? filter.salonId)!;
    const profile = await deps.catalog.profile(profileId).catch(() => null);
    if (profile?.ownerUserId !== user.id) throw forbidden('You can only see the agenda of your own profile');
    Object.assign(where, filter.barberId ? { barberId: filter.barberId } : { salonId: filter.salonId });
  } else {
    where.userId = user.id;
  }
  const [bookings, total] = await deps.db.$transaction([
    deps.db.booking.findMany({ where, orderBy: { startsAt: 'desc' }, skip: skipOf(page), take: page.size }),
    deps.db.booking.count({ where }),
  ]);
  return { bookings: bookings.map(toBookingView), total };
}
