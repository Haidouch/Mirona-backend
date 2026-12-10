import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAuthMiddleware,
  createTestTokens,
  createTokenVerifier,
  dispatchEvent,
  OutboxEventPublisher,
  RecordingEventPublisher,
  RecordingNotifier,
  testEvent,
  type EventPayloads,
  type EventType,
  type Role,
} from '@mirona/shared';
import { createApp } from '../src/app';
import {
  CLAIM_LEASE_MS,
  createEventHandlers,
  sendReminders,
  sweepExpiredHolds,
  sweepUnansweredRequests,
} from '../src/application/automation';
import type { BookingDeps } from '../src/application/deps';
import { cancelBooking } from '../src/application/lifecycle';
import { loadEnv } from '../src/config/env';
import { createDeps } from '../src/container';
import { FakeCatalog, FakeDirectory, FakePayments, FakeScheduler } from './fakes';

let now = new Date('2030-10-01T08:00:00.000Z');
const clock = () => now;
const catalog = new FakeCatalog();
const scheduler = new FakeScheduler(clock);
const payments = new FakePayments();
const directory = new FakeDirectory();
const notifier = new RecordingNotifier();
const events = new RecordingEventPublisher();

let deps: BookingDeps;
let api: ReturnType<typeof request>;
let tokens: Awaited<ReturnType<typeof createTestTokens>>;

const barberId = randomUUID();
const barberOwner = randomUUID();
const serviceId = randomUUID();
const manualServiceId = randomUUID();
const clientId = randomUUID();
const rules = {
  manualConfirmation: false,
  fullRefundHours: 24,
  partialRefundHours: 2,
  partialRefundPercent: 50,
};

const bearer = async (userId: string, roles: Role[]) => ({
  Authorization: `Bearer ${await tokens.sign(userId, roles)}`,
});
const asClient = () => bearer(clientId, ['client']);
const asBarber = () => bearer(barberOwner, ['barber']);
const inHours = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();

const book = async (body: object, key = randomUUID()) =>
  api
    .post('/bookings')
    .set(await asClient())
    .set('Idempotency-Key', key)
    .send({ barberId, serviceId, startsAt: inHours(48), ...body });

// what the RabbitMQ consumer does with a message (a redelivery reuses the id)
const deliver = <T extends EventType>(type: T, data: EventPayloads[T], id = randomUUID()) =>
  dispatchEvent(createEventHandlers(deps), { ...testEvent(type, data, id), occurredAt: now.toISOString() });

// Plays RabbitMQ and the other side of the saga for the commands booking published since the last call:
// schedule-service frees the slot, payment-service refunds and answers with RefundProcessed.
let settled = 0;
async function settle() {
  while (settled < events.events.length) {
    const { type, data } = events.events[settled++]!;
    if (type === 'SlotReleaseRequested') {
      await scheduler.release((data as EventPayloads['SlotReleaseRequested']).lockId);
    } else if (type === 'RefundRequested') {
      const command = data as EventPayloads['RefundRequested'];
      const total = payments.refund(command.paymentId, command.amount, command.idempotencyKey);
      await deliver('RefundProcessed', {
        paymentId: command.paymentId,
        bookingId: command.bookingId,
        amount: command.amount,
        totalRefunded: total,
        currency: command.currency,
        reason: command.reason,
      });
    }
  }
}
const stored = (id: string) => deps.db.booking.findUniqueOrThrow({ where: { id } });
const trail = async (id: string) =>
  (await deps.db.bookingHistory.findMany({ where: { bookingId: id }, orderBy: { createdAt: 'asc' } })).map(
    (h) => h.action,
  );

async function paidBooking(hoursAhead = 48) {
  const { body } = await book({ startsAt: inHours(hoursAhead) }).then((r) => r);
  const booking = body.data.booking;
  payments.succeed(booking.paymentId);
  await deliver('PaymentSucceeded', {
    paymentId: booking.paymentId,
    bookingId: booking.id,
    amount: 80,
    currency: 'MAD',
  });
  return booking as { id: string; paymentId: string };
}

beforeAll(async () => {
  tokens = await createTestTokens();
  deps = createDeps(loadEnv(), {
    catalog,
    scheduler,
    payments,
    directory,
    email: notifier,
    sms: notifier,
    events,
    clock,
  });
  api = request(
    createApp(
      deps,
      createAuthMiddleware(
        createTokenVerifier({ jwks: tokens.jwks, issuer: tokens.issuer, audience: tokens.audience }),
      ),
    ),
  );
  const profile = {
    id: barberId,
    type: 'barber' as const,
    ownerUserId: barberOwner,
    name: 'Hamid',
    timezone: 'Africa/Casablanca',
  };
  catalog.profiles.set(barberId, { ...profile, salonIds: [] });
  catalog.services.set(serviceId, {
    service: { id: serviceId, name: 'Dégradé', durationMins: 30, price: { amount: 80, currency: 'MAD' } },
    profile: { ...profile, bookingRules: rules },
    barberIds: [barberId],
  });
  catalog.services.set(manualServiceId, {
    service: { id: manualServiceId, name: 'Barbe', durationMins: 20, price: { amount: 50, currency: 'MAD' } },
    profile: { ...profile, bookingRules: { ...rules, manualConfirmation: true } },
    barberIds: [barberId],
  });
});
beforeEach(async () => {
  now = new Date('2030-10-01T08:00:00.000Z');
  await deps.db.$executeRawUnsafe(
    'TRUNCATE outbox_events, booking_history, bookings, processed_events CASCADE',
  );
  scheduler.holds.clear();
  payments.intents.clear();
  payments.refunds.length = 0;
  notifier.emails.length = 0;
  notifier.sms.length = 0;
  events.clear();
  settled = 0;
});
afterAll(() => deps.db.$disconnect());

describe('creating a booking', () => {
  it('holds the slot, publishes BookingCreated and starts the payment (spec 6.8)', async () => {
    const res = await book({});
    expect(res.status).toBe(201);
    const { booking, payment } = res.body.data;
    expect(booking).toMatchObject({
      status: 'provisional',
      price: { amount: 80, currency: 'MAD' },
      paymentMode: 'online',
    });
    expect(payment).toEqual({ id: booking.paymentId, clientSecret: 'secret_test' });
    expect(
      scheduler.statusOf((await deps.db.booking.findUniqueOrThrow({ where: { id: booking.id } })).lockId),
    ).toBe('locked');
    expect(events.ofType('BookingCreated')).toHaveLength(1);
  });

  it('never books twice with the same Idempotency-Key (spec 6.7)', async () => {
    const key = randomUUID();
    const first = await book({}, key);
    const again = await book({}, key);
    expect(again.body.data.booking.id).toBe(first.body.data.booking.id);
    expect(scheduler.holds.size).toBe(1);

    const missing = await api
      .post('/bookings')
      .set(await asClient())
      .send({ barberId, serviceId, startsAt: inHours(48) });
    expect(missing.status).toBe(400);
  });

  it('refuses a taken slot without leaving a half-made booking', async () => {
    await book({});
    const second = await book({});
    expect(second.status).toBe(409);
    expect(
      await deps.db.booking.count({ where: { status: 'cancelled', cancelReason: 'slot_unavailable' } }),
    ).toBe(1);
  });

  it('confirms at once when paid at the salon, unless the barber confirms manually', async () => {
    const direct = (await book({ paymentMode: 'at_salon' })).body.data.booking;
    expect(direct.status).toBe('confirmed');

    const manual = (
      await book({ paymentMode: 'at_salon', serviceId: manualServiceId, startsAt: inHours(72) })
    ).body.data.booking;
    expect(manual).toMatchObject({ status: 'provisional', awaitingBarber: true });
    expect((await api.post(`/bookings/${manual.id}/confirm`).set(await asClient())).status).toBe(403);
    const confirmed = await api.post(`/bookings/${manual.id}/confirm`).set(await asBarber());
    expect(confirmed.body.data.status).toBe('confirmed');
  });

  it('books a recurring series at the salon, all or nothing', async () => {
    const res = await book({ paymentMode: 'at_salon', recurrence: { count: 3, intervalWeeks: 2 } });
    expect(res.body.data.series).toHaveLength(3);
    expect((await book({ recurrence: { count: 3, intervalWeeks: 1 } })).body.error.code).toBe(
      'RECURRENCE_REQUIRES_AT_SALON',
    );
  });
});

describe('payment', () => {
  it('confirms the booking when the payment succeeds, once', async () => {
    const booking = (await book({})).body.data.booking;
    payments.succeed(booking.paymentId);
    const eventId = randomUUID();
    await deliver(
      'PaymentSucceeded',
      { paymentId: booking.paymentId, bookingId: booking.id, amount: 80, currency: 'MAD' },
      eventId,
    );
    await deliver(
      'PaymentSucceeded',
      { paymentId: booking.paymentId, bookingId: booking.id, amount: 80, currency: 'MAD' },
      eventId,
    );

    const stored = await deps.db.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(stored.status).toBe('confirmed');
    expect(scheduler.statusOf(stored.lockId)).toBe('booked');
    expect(events.ofType('BookingConfirmed')).toHaveLength(1);
  });

  it('cancels when the hold expires unpaid, and recovers a payment whose event was lost (spec 6.8)', async () => {
    const unpaid = (await book({})).body.data.booking;
    const lost = (await book({ startsAt: inHours(50) })).body.data.booking;
    payments.succeed(lost.paymentId);

    now = new Date(now.getTime() + 11 * 60_000);
    expect(await sweepExpiredHolds(deps)).toBe(2);

    expect(await deps.db.booking.findUniqueOrThrow({ where: { id: unpaid.id } })).toMatchObject({
      status: 'cancelled',
      cancelReason: 'payment_timeout',
    });
    expect((await deps.db.booking.findUniqueOrThrow({ where: { id: lost.id } })).status).toBe('confirmed');
  });
});

describe('cancelling', () => {
  it('refunds according to the salon policy at booking time', async () => {
    const early = await paidBooking(48);
    const middle = await paidBooking(5);
    const late = await paidBooking(1);
    for (const booking of [early, middle, late]) {
      await api
        .post(`/bookings/${booking.id}/cancel`)
        .set(await asClient())
        .send({ reason: 'empêchement' })
        .expect(200);
    }
    // the saga asked for the refunds the policy allows; payment-service makes them later
    expect(events.ofType('RefundRequested').map((r) => r.amount)).toEqual([80, 40]);
    expect(events.ofType('BookingCancelled').map((e) => e.refundAmount)).toEqual([80, 40, 0]);
    await settle();
    expect(payments.refunds.map((r) => r.amount)).toEqual([80, 40]);
    expect(Number((await stored(middle.id)).refundAmount)).toBe(40);
    expect(await trail(early.id)).toEqual(['created', 'paid', 'cancelled', 'refund_requested', 'refunded']);
  });

  it('refunds in full when the barber cancels, and frees the slot', async () => {
    const booking = await paidBooking(1);
    const res = await api
      .post(`/bookings/${booking.id}/cancel`)
      .set(await asBarber())
      .send({ reason: 'malade' });
    expect(res.body.data).toMatchObject({ status: 'cancelled', cancelledBy: 'staff' });
    await settle();
    expect(Number((await stored(booking.id)).refundAmount)).toBe(80);
    expect((await book({ startsAt: inHours(1) })).status).toBe(201);
  });

  it('cancels, releases and asks for the refund in one transaction: all of it or none', async () => {
    const booking = await paidBooking(48);
    const working = deps.events;
    deps.events = {
      publish: async (type) => {
        if (type === 'RefundRequested') throw new Error('database gone');
      },
    };
    try {
      await api
        .post(`/bookings/${booking.id}/cancel`)
        .set(await asClient())
        .send({})
        .expect(500);
    } finally {
      deps.events = working;
    }
    expect((await stored(booking.id)).status).toBe('confirmed');
    expect(await trail(booking.id)).toEqual(['created', 'paid']);
  });

  it('writes the cancellation and its commands to the outbox together', async () => {
    const booking = await paidBooking(48);
    await cancelBooking(
      { ...deps, events: new OutboxEventPublisher(deps.db, 'booking') },
      await stored(booking.id),
      'client',
      clientId,
      null,
    );
    const outbox = await deps.db.outboxEvent.findMany({ orderBy: { seq: 'asc' } });
    expect(outbox.map((e) => e.type)).toEqual([
      'SlotReleaseRequested',
      'RefundRequested',
      'BookingCancelled',
    ]);
    expect(outbox[1]!.payload).toMatchObject({ amount: 80, idempotencyKey: `cancel-${booking.id}` });
  });

  it('refunds in full a payment that arrives after the booking was cancelled', async () => {
    const booking = (await book({})).body.data.booking;
    await api
      .post(`/bookings/${booking.id}/cancel`)
      .set(await asClient())
      .send({})
      .expect(200);
    payments.succeed(booking.paymentId);
    await deliver('PaymentSucceeded', {
      paymentId: booking.paymentId,
      bookingId: booking.id,
      amount: 80,
      currency: 'MAD',
    });
    expect(events.ofType('RefundRequested')).toEqual([
      expect.objectContaining({
        amount: 80,
        reason: 'late_payment',
        idempotencyKey: `late-payment-${booking.id}`,
      }),
    ]);
    await settle();
    expect(Number((await stored(booking.id)).refundAmount)).toBe(80);
    expect((await trail(booking.id)).at(-1)).toBe('late_payment_refunded');
  });

  it('records a refund payment-service could not make', async () => {
    const booking = await paidBooking(48);
    await deliver('RefundFailed', {
      paymentId: booking.paymentId,
      bookingId: booking.id,
      amount: 80,
      idempotencyKey: `cancel-${booking.id}`,
      reason: 'REFUND_DECLINED: charge disputed',
    });
    expect((await trail(booking.id)).at(-1)).toBe('refund_failed');
  });
});

describe('after booking', () => {
  it('reschedules within the rules', async () => {
    const booking = (await book({ paymentMode: 'at_salon' })).body.data.booking;
    const moved = await api
      .post(`/bookings/${booking.id}/reschedule`)
      .set(await asClient())
      .send({ startsAt: inHours(72) });
    expect(moved.body.data).toMatchObject({ startsAt: inHours(72), rescheduleCount: 1 });
    // the old time is free again, once schedule-service got the release
    expect(events.ofType('SlotReleaseRequested')).toHaveLength(1);
    await settle();
    expect((await book({ paymentMode: 'at_salon' })).status).toBe(201);

    now = new Date(new Date(inHours(71)).getTime());
    const tooLate = await api
      .post(`/bookings/${booking.id}/reschedule`)
      .set(await asClient())
      .send({ startsAt: inHours(48) });
    expect(tooLate.body.error.code).toBe('TOO_LATE_TO_RESCHEDULE');
  });

  it('completes after the start time (enabling reviews) and enforces the no-show rule', async () => {
    const booking = (await book({ paymentMode: 'at_salon', startsAt: inHours(1) })).body.data.booking;
    expect((await api.post(`/bookings/${booking.id}/complete`).set(await asBarber())).body.error.code).toBe(
      'NOT_STARTED',
    );
    now = new Date(now.getTime() + 2 * 3_600_000);
    await api
      .post(`/bookings/${booking.id}/complete`)
      .set(await asBarber())
      .expect(200);
    expect(events.ofType('BookingCompleted')).toHaveLength(1);

    for (const hours of [3, 4]) {
      const missed = (await book({ paymentMode: 'at_salon', startsAt: inHours(hours) })).body.data.booking;
      now = new Date(new Date(inHours(hours)).getTime() + 3_600_000);
      await api
        .post(`/bookings/${missed.id}/no-show`)
        .set(await asBarber())
        .expect(200);
    }
    expect((await book({ paymentMode: 'at_salon' })).body.error.code).toBe('PREPAYMENT_REQUIRED');
    expect((await book({ paymentMode: 'online' })).status).toBe(201);
  });

  it('cancels a request the barber never answered', async () => {
    const booking = (await book({ paymentMode: 'at_salon', serviceId: manualServiceId })).body.data.booking;
    now = new Date(now.getTime() + 25 * 3_600_000);
    expect(await sweepUnansweredRequests(deps)).toBe(1);
    expect((await deps.db.booking.findUniqueOrThrow({ where: { id: booking.id } })).cancelReason).toBe(
      'no_barber_response',
    );
  });

  it('sends the 24 h and 1 h reminders once each, by e-mail and SMS (spec 6.3)', async () => {
    directory.contactsById.set(clientId, {
      id: clientId,
      name: 'Sara',
      email: 'sara@mail.test',
      phone: '+212600000000',
    });
    await book({ paymentMode: 'at_salon', startsAt: inHours(20) });
    expect(await sendReminders(deps)).toBe(1);
    expect(await sendReminders(deps)).toBe(0);
    now = new Date(now.getTime() + 19.5 * 3_600_000);
    expect(await sendReminders(deps)).toBe(1);
    expect(notifier.emails).toHaveLength(2);
    expect(notifier.sms.map((m) => m.to)).toEqual(['+212600000000', '+212600000000']);
  });

  it('does not send the e-mail again when the reminder SMS fails', async () => {
    directory.contactsById.set(clientId, {
      id: clientId,
      name: 'Sara',
      email: 'sara@mail.test',
      phone: '+212600000000',
    });
    const working = deps.sms;
    deps.sms = {
      available: true,
      send: async () => {
        throw new Error('Twilio is down');
      },
    };
    try {
      await book({ paymentMode: 'at_salon', startsAt: inHours(20) });
      expect(await sendReminders(deps)).toBe(1);
      expect(await sendReminders(deps)).toBe(0);
      expect(notifier.emails).toHaveLength(1);
    } finally {
      deps.sms = working;
    }
  });
});

describe('access and GDPR', () => {
  it('shows clients their own bookings and barbers their agenda', async () => {
    await book({ paymentMode: 'at_salon' });
    expect((await api.get('/bookings').set(await asClient())).body.meta.total).toBe(1);
    expect((await api.get('/bookings').set(await bearer(randomUUID(), ['client']))).body.meta.total).toBe(0);
    expect((await api.get(`/bookings?barberId=${barberId}`).set(await asBarber())).body.meta.total).toBe(1);
    expect(
      (await api.get(`/bookings?barberId=${barberId}`).set(await bearer(randomUUID(), ['barber']))).status,
    ).toBe(403);
  });

  it('cancels and refunds upcoming bookings of a deleted account', async () => {
    const booking = await paidBooking(48);
    await deliver('UserDeleted', { userId: clientId });
    expect(await deps.db.booking.findUniqueOrThrow({ where: { id: booking.id } })).toMatchObject({
      status: 'cancelled',
      cancelReason: 'account_deleted',
    });
    await settle();
    expect(payments.refunds).toHaveLength(1);
  });
});

describe('event inbox', () => {
  const succeeded = (booking: { id: string; paymentId: string }) => ({
    paymentId: booking.paymentId,
    bookingId: booking.id,
    amount: 80,
    currency: 'MAD',
  });

  it('leaves an event another worker is handling to the retry', async () => {
    const booking = (await book({})).body.data.booking;
    payments.succeed(booking.paymentId);
    const eventId = randomUUID();
    await deps.db.processedEvent.create({ data: { id: eventId, type: 'PaymentSucceeded' } });
    await expect(deliver('PaymentSucceeded', succeeded(booking), eventId)).rejects.toThrow(
      /handled elsewhere/,
    );
    expect((await stored(booking.id)).status).toBe('provisional');
  });

  it('takes over an event whose worker died while handling it', async () => {
    const booking = (await book({})).body.data.booking;
    payments.succeed(booking.paymentId);
    const eventId = randomUUID();
    await deps.db.processedEvent.create({
      data: {
        id: eventId,
        type: 'PaymentSucceeded',
        claimedAt: new Date(Date.now() - CLAIM_LEASE_MS - 1_000),
      },
    });
    await deliver('PaymentSucceeded', succeeded(booking), eventId);
    expect((await stored(booking.id)).status).toBe('confirmed');
    expect(
      (await deps.db.processedEvent.findUniqueOrThrow({ where: { id: eventId } })).processedAt,
    ).not.toBeNull();
  });
});
