import type { DomainEvent, EventHandlers, EventType } from '@mirona/shared';
import { Prisma } from '../db';
import { history } from './bookings';
import type { BookingDeps } from './deps';
import { cancelBooking, confirmPaid } from './lifecycle';

// A claim older than this, never marked processed, belongs to a worker that died while handling it.
export const CLAIM_LEASE_MS = 2 * 60_000;

// Applies an event once per id, though RabbitMQ delivers at least once. The handlers call other services, so
// they can't run in one transaction: the event is claimed first, then marked processed. A failure gives the
// claim back for the broker's retry; a crash leaves a claim that the next delivery takes over once it is stale.
export async function once<T extends EventType>(
  deps: BookingDeps,
  event: DomainEvent<T>,
  apply: () => Promise<void>,
) {
  if (!(await claim(deps, event))) return;
  try {
    await apply();
  } catch (error) {
    await deps.db.processedEvent.delete({ where: { id: event.id } }).catch(() => undefined);
    throw error;
  }
  await deps.db.processedEvent.update({ where: { id: event.id }, data: { processedAt: new Date() } });
}

async function claim(deps: BookingDeps, event: DomainEvent): Promise<boolean> {
  try {
    await deps.db.processedEvent.create({ data: { id: event.id, type: event.type } });
    return true;
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  }
  const current = await deps.db.processedEvent.findUnique({ where: { id: event.id } });
  if (!current) return claim(deps, event);
  if (current.processedAt) return false;
  if (Date.now() - current.claimedAt.getTime() < CLAIM_LEASE_MS) {
    // another worker is on it right now: this copy comes back after the retry delay
    throw new Error(`event ${event.id} is being handled elsewhere`);
  }
  const taken = await deps.db.processedEvent.updateMany({
    where: { id: event.id, processedAt: null, claimedAt: current.claimedAt },
    data: { claimedAt: new Date() },
  });
  if (taken.count === 0) throw new Error(`event ${event.id} is being handled elsewhere`);
  deps.logger.warn({ eventId: event.id, type: event.type }, 'took over a stale event claim');
  return true;
}

export function createEventHandlers(deps: BookingDeps): EventHandlers {
  return {
    PaymentSucceeded: (event) =>
      once(deps, event, async () => {
        const booking = await deps.db.booking.findUnique({ where: { id: event.data.bookingId } });
        if (!booking || booking.paymentId !== event.data.paymentId) return;
        await confirmPaid(deps, booking);
      }),

    // spec 6.8: a failed payment leaves the booking provisional while the hold lasts, so the client can retry;
    // when the hold expires the sweep cancels it
    PaymentFailed: (event) =>
      once(deps, event, async () => {
        const booking = await deps.db.booking.findUnique({ where: { id: event.data.bookingId } });
        if (!booking) return;
        await history(deps.db, booking.id, 'payment_failed', null, { reason: event.data.reason });
      }),

    // the end of the saga's refund step, and refunds an admin made in payment-service or the gateway's dashboard
    RefundProcessed: (event) =>
      once(deps, event, async () => {
        const { data } = event;
        const booking = await deps.db.booking.findUnique({ where: { id: data.bookingId } });
        if (!booking || booking.paymentId !== data.paymentId) return;
        await deps.db.$transaction(async (tx) => {
          // the running total: refunds can be reported in any order, the largest is the latest
          await tx.booking.updateMany({
            where: { id: booking.id, refundAmount: { lt: data.totalRefunded } },
            data: { refundAmount: data.totalRefunded },
          });
          await history(
            tx,
            booking.id,
            data.reason === 'late_payment' ? 'late_payment_refunded' : 'refunded',
            null,
            {
              amount: data.amount,
              reason: data.reason,
            },
          );
        });
      }),

    // payment-service could not refund (the gateway refused it): recorded for support to follow up
    RefundFailed: (event) =>
      once(deps, event, async () => {
        const { data } = event;
        deps.logger.error({ ...data }, 'refund failed, needs a manual follow-up');
        const booking = await deps.db.booking.findUnique({ where: { id: data.bookingId } });
        if (!booking) return;
        await history(deps.db, booking.id, 'refund_failed', null, {
          amount: data.amount,
          reason: data.reason,
        });
      }),

    // GDPR erasure: upcoming appointments are cancelled and refunded, past ones keep only the anonymous id
    UserDeleted: async (event) => {
      const upcoming = await deps.db.booking.findMany({
        where: {
          userId: event.data.userId,
          status: { in: ['provisional', 'confirmed'] },
          startsAt: { gt: deps.clock() },
        },
      });
      for (const booking of upcoming) await cancelBooking(deps, booking, 'system', null, 'account_deleted');
    },
  };
}

// --- periodic work (every SWEEP_INTERVAL_MS) ---

// Online bookings whose hold expired: maybe the payment event got lost, so ask payment-service first.
export async function sweepExpiredHolds(deps: BookingDeps): Promise<number> {
  const expired = await deps.db.booking.findMany({
    where: { status: 'provisional', paymentMode: 'online', holdExpiresAt: { lte: deps.clock() } },
  });
  for (const booking of expired) {
    try {
      const payment = booking.paymentId ? await deps.payments.sync(booking.paymentId) : null;
      if (payment?.status === 'succeeded') await confirmPaid(deps, booking);
      else await cancelBooking(deps, booking, 'system', null, 'payment_timeout');
    } catch (err) {
      deps.logger.error({ err, bookingId: booking.id }, 'expired hold not handled, will retry');
    }
  }
  return expired.length;
}

export async function sweepUnansweredRequests(deps: BookingDeps): Promise<number> {
  const deadline = new Date(deps.clock().getTime() - deps.env.BARBER_RESPONSE_HOURS * 3_600_000);
  const stale = await deps.db.booking.findMany({
    where: { status: 'provisional', awaitingBarber: true, createdAt: { lte: deadline } },
  });
  for (const booking of stale) await cancelBooking(deps, booking, 'system', null, 'no_barber_response');
  return stale.length;
}

const REMINDERS = [
  { key: '24h', hours: 24, label: 'demain' },
  { key: '1h', hours: 1, label: 'dans une heure' },
] as const;

// spec 6.3: automatic reminders 24 h and 1 h before, by e-mail and SMS
export async function sendReminders(deps: BookingDeps): Promise<number> {
  const now = deps.clock();
  let sent = 0;
  for (const reminder of REMINDERS) {
    const due = await deps.db.booking.findMany({
      where: {
        status: 'confirmed',
        startsAt: { gt: now, lte: new Date(now.getTime() + reminder.hours * 3_600_000) },
        NOT: { remindersSent: { has: reminder.key } },
      },
      take: 200,
    });
    if (due.length === 0) continue;
    const contacts = new Map(
      (await deps.directory.contacts([...new Set(due.map((b) => b.userId))])).map((c) => [c.id, c]),
    );

    for (const booking of due) {
      const contact = contacts.get(booking.userId);
      const when = booking.startsAt.toLocaleString('fr-MA', {
        timeZone: 'Africa/Casablanca',
        dateStyle: 'full',
        timeStyle: 'short',
      });
      const text = `Rappel ${deps.env.APP_NAME} : votre rendez-vous « ${booking.serviceName} » est ${reminder.label}, le ${when}.`;
      try {
        if (contact?.email) {
          await deps.email.send({
            to: contact.email,
            subject: `${deps.env.APP_NAME} : rappel de rendez-vous`,
            text,
            html: `<p>Bonjour ${contact.name},</p><p>${text}</p>`,
          });
        }
      } catch (err) {
        // not marked: the next sweep tries again
        deps.logger.error({ err, bookingId: booking.id }, 'reminder e-mail not delivered');
        continue;
      }
      // the SMS is a bonus: when it fails the reminder still counts as sent, or the e-mail would go out again
      if (contact?.phone && deps.sms.available) {
        await deps.sms
          .send(contact.phone, text)
          .catch((err: unknown) =>
            deps.logger.warn({ err, bookingId: booking.id }, 'reminder SMS not delivered'),
          );
      }
      // marked even without contact details, so we don't retry forever
      await deps.db.booking.update({
        where: { id: booking.id },
        data: { remindersSent: { push: reminder.key } },
      });
      sent++;
    }
  }
  return sent;
}

export async function runSweeps(deps: BookingDeps): Promise<void> {
  await sweepExpiredHolds(deps);
  await sweepUnansweredRequests(deps);
  await sendReminders(deps);
}
