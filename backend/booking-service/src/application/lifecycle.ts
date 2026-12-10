import { AppError, badRequest, conflict, forbidden, type AuthUser } from '@mirona/shared';
import type { Booking, BookingStatus, Prisma } from '../db';
import {
  canMove,
  isActive,
  refundAmount,
  toBookingView,
  toSnapshot,
  type Actor,
  type RefundPolicy,
} from '../domain/policy';
import { history, loadFor } from './bookings';
import type { BookingDeps } from './deps';

type Tx = Prisma.TransactionClient;

// Moves a booking only if nobody changed its status in the meantime (two staff clicking at once).
async function transition(
  tx: Tx,
  booking: Booking,
  to: BookingStatus,
  data: Prisma.BookingUpdateInput,
): Promise<Booking> {
  if (!canMove(booking.status, to)) {
    throw conflict(`A ${booking.status} booking cannot become ${to}`, 'INVALID_TRANSITION');
  }
  const moved = await tx.booking.updateMany({
    where: { id: booking.id, status: booking.status },
    data: { ...data, status: to } as Prisma.BookingUpdateManyMutationInput,
  });
  if (moved.count === 0) throw conflict('The booking changed meanwhile, reload it', 'CONCURRENT_UPDATE');
  return tx.booking.findUniqueOrThrow({ where: { id: booking.id } });
}

const requireStaff = (actor: Actor) => {
  if (actor !== 'staff' && actor !== 'admin')
    throw forbidden('Only the barber, the salon or an admin can do this');
};

const paidAmount = (booking: Booking) =>
  booking.paymentMode === 'online' && booking.status === 'confirmed' ? Number(booking.priceAmount) : 0;

// --- the barber answers a booking that needs manual confirmation (spec 6.7) ---

export async function confirmByBarber(deps: BookingDeps, user: AuthUser, id: string) {
  const { booking, actor } = await loadFor(deps, user, id);
  requireStaff(actor);
  if (!booking.awaitingBarber)
    throw conflict('This booking is not waiting for confirmation', 'NOT_AWAITING_CONFIRMATION');
  const confirmed = await deps.db.$transaction(async (tx) => {
    const moved = await transition(tx, booking, 'confirmed', {
      awaitingBarber: false,
      confirmedAt: deps.clock(),
    });
    await history(tx, id, 'confirmed', user.id);
    await deps.events.publish('BookingConfirmed', toSnapshot(moved), tx);
    return moved;
  });
  return toBookingView(confirmed);
}

// --- cancellation with the refund policy of the salon at booking time ---

// The booking saga's compensation, in the cancelling transaction: the time goes back to schedule-service and
// the money back to the client (payment-service), each as a command that RabbitMQ delivers until it is done.
// The refund arrives later as RefundProcessed (or RefundFailed).
async function cancelWithin(
  deps: BookingDeps,
  tx: Tx,
  booking: Booking,
  cancelledBy: Actor,
  actorId: string | null,
  reason: string | null,
) {
  const refund = refundAmount({
    paid: paidAmount(booking),
    startsAt: booking.startsAt,
    now: deps.clock(),
    policy: booking.policy as unknown as RefundPolicy,
    cancelledBy,
  });
  const cancelled = await transition(tx, booking, 'cancelled', {
    cancelledAt: deps.clock(),
    cancelledBy,
    cancelReason: reason,
    awaitingBarber: false,
    holdExpiresAt: null,
  });
  await history(tx, booking.id, 'cancelled', actorId, { by: cancelledBy, reason, refund });
  if (booking.lockId) {
    await deps.events.publish(
      'SlotReleaseRequested',
      { lockId: booking.lockId, bookingId: booking.id, reason: 'cancelled' },
      tx,
    );
  }
  if (refund > 0 && booking.paymentId) {
    await deps.events.publish(
      'RefundRequested',
      {
        paymentId: booking.paymentId,
        bookingId: booking.id,
        amount: refund,
        currency: booking.priceCurrency,
        idempotencyKey: `cancel-${booking.id}`,
        reason: 'cancellation',
      },
      tx,
    );
    await history(tx, booking.id, 'refund_requested', null, { amount: refund });
  }
  await deps.events.publish(
    'BookingCancelled',
    { ...toSnapshot(cancelled), reason, refundAmount: refund },
    tx,
  );
  return cancelled;
}

export async function cancelBooking(
  deps: BookingDeps,
  booking: Booking,
  cancelledBy: Actor,
  actorId: string | null,
  reason: string | null,
) {
  if (!isActive(booking.status)) throw conflict('This booking is already closed', 'INVALID_TRANSITION');
  if (cancelledBy === 'client' && booking.startsAt <= deps.clock()) {
    throw badRequest('The appointment has already started', 'TOO_LATE_TO_CANCEL');
  }
  const cancelled = await deps.db.$transaction((tx) =>
    cancelWithin(deps, tx, booking, cancelledBy, actorId, reason),
  );
  return toBookingView(cancelled);
}

export async function cancelByUser(deps: BookingDeps, user: AuthUser, id: string, reason: string | null) {
  const { booking, actor } = await loadFor(deps, user, id);
  return cancelBooking(deps, booking, actor, user.id, reason);
}

export async function declineByBarber(deps: BookingDeps, user: AuthUser, id: string, reason: string | null) {
  const { booking, actor } = await loadFor(deps, user, id);
  requireStaff(actor);
  if (!booking.awaitingBarber)
    throw conflict('This booking is not waiting for confirmation', 'NOT_AWAITING_CONFIRMATION');
  return cancelBooking(deps, booking, actor, user.id, reason ?? 'declined');
}

// --- reschedule: a new hold first, then the old time is freed ---

export async function reschedule(deps: BookingDeps, user: AuthUser, id: string, startsAt: Date) {
  const { booking, actor } = await loadFor(deps, user, id);
  if (!isActive(booking.status))
    throw conflict('Only an upcoming booking can be moved', 'INVALID_TRANSITION');
  const now = deps.clock();
  if (actor === 'client') {
    if (booking.startsAt.getTime() - now.getTime() < deps.env.RESCHEDULE_MIN_HOURS * 3_600_000) {
      throw badRequest(
        `Bookings can be moved up to ${deps.env.RESCHEDULE_MIN_HOURS} h before the appointment`,
        'TOO_LATE_TO_RESCHEDULE',
      );
    }
    if (booking.rescheduleCount >= deps.env.MAX_RESCHEDULES) {
      throw badRequest('This booking cannot be moved again', 'TOO_MANY_RESCHEDULES');
    }
  }
  const durationMins = (booking.endsAt.getTime() - booking.startsAt.getTime()) / 60_000;
  const awaitingPayment = booking.status === 'provisional' && booking.paymentMode === 'online';
  // the new time is taken synchronously: the client needs the answer now
  const hold = await deps.scheduler.lock({
    barberId: booking.barberId,
    startsAt,
    durationMins,
    bookingId: booking.id,
    ...(awaitingPayment && { ttlMs: deps.env.PAYMENT_HOLD_MS }),
  });
  try {
    if (!awaitingPayment) await deps.scheduler.book(hold.lockId, booking.id);
    const moved = await deps.db.$transaction(async (tx) => {
      const updated = await tx.booking.updateMany({
        where: { id, status: booking.status, startsAt: booking.startsAt },
        data: {
          startsAt,
          endsAt: new Date(startsAt.getTime() + durationMins * 60_000),
          lockId: hold.lockId,
          holdExpiresAt: awaitingPayment && hold.expiresAt ? new Date(hold.expiresAt) : null,
          rescheduleCount: { increment: 1 },
          remindersSent: [],
        },
      });
      if (updated.count === 0)
        throw conflict('The booking changed meanwhile, reload it', 'CONCURRENT_UPDATE');
      const after = await tx.booking.findUniqueOrThrow({ where: { id } });
      await history(tx, id, 'rescheduled', user.id, { from: booking.startsAt, to: startsAt });
      // the old time is freed once the move is saved
      if (booking.lockId) {
        await deps.events.publish(
          'SlotReleaseRequested',
          { lockId: booking.lockId, bookingId: id, reason: 'released' },
          tx,
        );
      }
      await deps.events.publish(
        'BookingRescheduled',
        { ...toSnapshot(after), previousStartsAt: booking.startsAt.toISOString() },
        tx,
      );
      return after;
    });
    return toBookingView(moved);
  } catch (error) {
    // the move didn't happen: give the new time back (best effort, an unbooked hold also expires on its own)
    await deps.scheduler
      .release(hold.lockId, 'released')
      .catch((err: unknown) => deps.logger.warn({ err, lockId: hold.lockId }, 'new hold not released'));
    throw error;
  }
}

// --- after the appointment time ---

async function closeAfterStart(deps: BookingDeps, user: AuthUser, id: string, to: 'completed' | 'no_show') {
  const { booking, actor } = await loadFor(deps, user, id);
  requireStaff(actor);
  if (booking.startsAt > deps.clock()) throw badRequest('The appointment has not started yet', 'NOT_STARTED');
  const closed = await deps.db.$transaction(async (tx) => {
    const moved = await transition(tx, booking, to, to === 'completed' ? { completedAt: deps.clock() } : {});
    await history(tx, id, to, user.id);
    // a completed booking lets the client leave a review (profile-service)
    if (to === 'completed') await deps.events.publish('BookingCompleted', toSnapshot(moved), tx);
    return moved;
  });
  return toBookingView(closed);
}

export const completeBooking = (deps: BookingDeps, user: AuthUser, id: string) =>
  closeAfterStart(deps, user, id, 'completed');

// spec 6.3: no-shows are recorded; too many and the client must pay online next time
export const markNoShow = (deps: BookingDeps, user: AuthUser, id: string) =>
  closeAfterStart(deps, user, id, 'no_show');

// --- payment results ---

// The client paid: the hold becomes a booking. If the hold expired meanwhile we try to take the
// time again; if someone else got it, the client is refunded in full.
export async function confirmPaid(deps: BookingDeps, booking: Booking): Promise<void> {
  if (booking.status === 'cancelled') {
    // paid after cancelling or after the hold expired: all of it goes back (the key makes a repeat harmless)
    if (booking.paymentId) {
      const paymentId = booking.paymentId;
      await deps.db.$transaction(async (tx) => {
        await deps.events.publish(
          'RefundRequested',
          {
            paymentId,
            bookingId: booking.id,
            amount: Number(booking.priceAmount),
            currency: booking.priceCurrency,
            idempotencyKey: `late-payment-${booking.id}`,
            reason: 'late_payment',
          },
          tx,
        );
        await history(tx, booking.id, 'refund_requested', null, {
          amount: Number(booking.priceAmount),
          reason: 'late_payment',
        });
      });
    }
    return;
  }
  if (booking.status !== 'provisional') return;

  let lockId = booking.lockId;
  try {
    await deps.scheduler.book(booking.lockId!, booking.id);
  } catch (error) {
    if (!(error instanceof AppError) || ![404, 409, 410].includes(error.status)) throw error;
    const durationMins = (booking.endsAt.getTime() - booking.startsAt.getTime()) / 60_000;
    try {
      const hold = await deps.scheduler.lock({
        barberId: booking.barberId,
        startsAt: booking.startsAt,
        durationMins,
        bookingId: booking.id,
      });
      await deps.scheduler.book(hold.lockId, booking.id);
      lockId = hold.lockId;
    } catch {
      // the time is gone: the paid booking is cancelled by the system, which refunds it in full
      await deps.db.$transaction(async (tx) => {
        const confirmed = await transition(tx, booking, 'confirmed', {
          holdExpiresAt: null,
          confirmedAt: deps.clock(),
        });
        await cancelWithin(
          deps,
          tx,
          { ...confirmed, lockId: null },
          'system',
          null,
          'slot_lost_after_payment',
        );
      });
      return;
    }
  }
  await deps.db.$transaction(async (tx) => {
    const confirmed = await transition(tx, booking, 'confirmed', {
      lockId,
      holdExpiresAt: null,
      confirmedAt: deps.clock(),
    });
    await history(tx, booking.id, 'paid', null, { paymentId: booking.paymentId });
    await deps.events.publish('BookingConfirmed', toSnapshot(confirmed), tx);
  });
}
