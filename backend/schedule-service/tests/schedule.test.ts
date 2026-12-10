import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAuthMiddleware,
  createTestTokens,
  createTokenVerifier,
  dispatchEvent,
  notFound,
  RecordingEventPublisher,
  testEvent,
  type ServiceClient,
} from '@mirona/shared';
import { createApp } from '../src/app';
import { createEventHandlers } from '../src/application/consumers';
import { sweepExpiredLocks, type ScheduleDeps } from '../src/application/schedules';
import { loadEnv } from '../src/config/env';
import { createDeps } from '../src/container';

const barberId = randomUUID();
const salonId = randomUUID();
const barberOwner = randomUUID();
const salonOwner = randomUUID();
const serviceId = randomUUID();

const profiles = new Map<string, object>([
  [
    barberId,
    {
      id: barberId,
      type: 'barber',
      ownerUserId: barberOwner,
      timezone: 'Africa/Casablanca',
      salonIds: [salonId],
    },
  ],
  [
    salonId,
    { id: salonId, type: 'salon', ownerUserId: salonOwner, timezone: 'Africa/Casablanca', salonIds: [] },
  ],
]);
const fakeProfiles: ServiceClient = {
  get: async <T>(path: string) => {
    if (path === `/internal/services/${serviceId}`)
      return { service: { durationMins: 45 }, barberIds: [barberId] } as T;
    const profile = profiles.get(path.split('/').pop()!);
    if (!profile) throw notFound('Profile');
    return profile as T;
  },
  post: async () => undefined as never,
  patch: async () => undefined as never,
  delete: async () => undefined as never,
};

let deps: ScheduleDeps;
let api: ReturnType<typeof request>;
let tokens: Awaited<ReturnType<typeof createTestTokens>>;
const events = new RecordingEventPublisher();
const internal = { 'x-internal-token': 'test-internal-token-0123456789abcdef' };
const as = async (userId: string, roles: ('barber' | 'salon' | 'client')[]) => ({
  Authorization: `Bearer ${await tokens.sign(userId, roles)}`,
});

// a Monday far enough ahead, outside Ramadan (when Morocco moves from UTC+1 to UTC+0)
const day = '2030-10-07';
const at = (time: string) => `${day}T${time}:00.000Z`;

beforeAll(async () => {
  tokens = await createTestTokens();
  deps = createDeps(loadEnv(), { profiles: fakeProfiles, events });
  api = request(
    createApp(
      deps,
      createAuthMiddleware(
        createTokenVerifier({ jwks: tokens.jwks, issuer: tokens.issuer, audience: tokens.audience }),
      ),
    ),
  );
});
beforeEach(async () => {
  await deps.db.$executeRawUnsafe(
    'TRUNCATE reservations, schedule_exceptions, working_hours, schedules CASCADE',
  );
  events.clear();
  // Monday 09:00-12:00 local (08:00-11:00 UTC)
  await api
    .put(`/schedules/${barberId}/hours`)
    .set(await as(barberOwner, ['barber']))
    .send({ hours: [{ dayOfWeek: 1, startTime: '09:00', endTime: '12:00' }] })
    .expect(200);
});
afterAll(() => deps.db.$disconnect());

const lock = (startsAt: string, extra: object = {}) =>
  api
    .post('/internal/slots/lock')
    .set(internal)
    .send({ barberId, startsAt, durationMins: 45, ...extra });

describe('working hours and availability', () => {
  it('lets the barber or their salon manage the schedule, nobody else', async () => {
    const hours = { hours: [{ dayOfWeek: 2, startTime: '10:00', endTime: '18:00' }] };
    await api
      .put(`/schedules/${barberId}/hours`)
      .set(await as(salonOwner, ['salon']))
      .send(hours)
      .expect(200);
    expect(
      (
        await api
          .put(`/schedules/${barberId}/hours`)
          .set(await as(randomUUID(), ['barber']))
          .send(hours)
      ).status,
    ).toBe(403);
    expect((await api.put(`/schedules/${barberId}/hours`).send(hours)).status).toBe(401);
  });

  it('computes slots from the service duration', async () => {
    const res = await api
      .get(`/schedules/${barberId}/available?date=${day}&serviceId=${serviceId}`)
      .expect(200);
    expect(res.body.data.durationMins).toBe(45);
    expect(res.body.data.slots[0]).toEqual({ startsAt: at('08:00'), endsAt: at('08:45') });
    expect(res.body.data.slots.at(-1)).toEqual({ startsAt: at('10:15'), endsAt: at('11:00') });
  });

  it('generates no slots during an exception such as holidays (spec 5.8)', async () => {
    await api
      .post(`/schedules/${barberId}/exceptions`)
      .set(await as(barberOwner, ['barber']))
      .send({ startDate: day, reason: 'congé' })
      .expect(201);
    const res = await api.get(`/schedules/${barberId}/available?date=${day}&duration=30`).expect(200);
    expect(res.body.data.slots).toEqual([]);
    expect((await lock(at('08:00'))).body.error.code).toBe('BARBER_UNAVAILABLE');
    // the reason stays private
    expect((await api.get(`/schedules/${barberId}/exceptions`)).body.data[0]).not.toHaveProperty('reason');
  });
});

describe('holds', () => {
  it('lets only one of two concurrent holds on the same time succeed (spec 5.8)', async () => {
    const [first, second] = await Promise.all([lock(at('08:00')), lock(at('08:30'))]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect([first, second].find((r) => r.status === 409)!.body.error.code).toBe('SLOT_UNAVAILABLE');
  });

  it('tries again when Postgres aborts a hold as a deadlock (two inserts at the same instant)', async () => {
    const realTransaction = deps.db.$transaction.bind(deps.db);
    let attempts = 0;
    deps.db.$transaction = ((...args: Parameters<typeof realTransaction>) => {
      attempts++;
      if (attempts === 1) {
        throw Object.assign(new Error('Transaction failed due to a write conflict or a deadlock'), {
          code: 'P2034',
        });
      }
      return realTransaction(...args);
    }) as typeof deps.db.$transaction;
    try {
      await lock(at('08:00')).expect(201);
      expect(attempts).toBe(2);
    } finally {
      deps.db.$transaction = realTransaction;
    }
  });

  it('gives a time to exactly one of many simultaneous requests, the others get 409, never 500', async () => {
    const times = ['08:00', '08:15', '08:30', '08:00', '08:15', '08:30', '08:00', '08:15', '08:30', '08:00'];
    const results = await Promise.all(times.map((time) => lock(at(time))));
    expect(results.map((r) => r.status).sort()).toEqual([201, ...Array(9).fill(409)]);
  });

  it('removes held time from availability and frees it when the hold expires', async () => {
    const held = (await lock(at('08:00'), { ttlMs: 10_000 }).expect(201)).body.data;
    const before = await api.get(`/schedules/${barberId}/available?date=${day}&duration=45`);
    expect(before.body.data.slots.map((s: { startsAt: string }) => s.startsAt)).not.toContain(at('08:00'));

    await deps.db.reservation.update({
      where: { id: held.lockId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await sweepExpiredLocks(deps)).toBe(1);
    expect(events.ofType('SlotReleased')).toEqual([{ lockId: held.lockId, barberId, reason: 'expired' }]);
    await lock(at('08:00')).expect(201);
  });

  it('turns a hold into a booking, and refuses to book an expired hold', async () => {
    const bookingId = randomUUID();
    const held = (await lock(at('08:00')).expect(201)).body.data;
    const booked = await api
      .post(`/internal/slots/${held.lockId}/book`)
      .set(internal)
      .send({ bookingId })
      .expect(200);
    expect(booked.body.data).toMatchObject({ status: 'booked', bookingId, expiresAt: null });

    const other = (await lock(at('10:00')).expect(201)).body.data;
    await deps.db.reservation.update({
      where: { id: other.lockId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (await api.post(`/internal/slots/${other.lockId}/book`).set(internal).send({ bookingId: randomUUID() }))
        .status,
    ).toBe(410);
  });

  it('releases a hold, and refuses times outside working hours or in the past', async () => {
    const held = (await lock(at('08:00')).expect(201)).body.data;
    await api.post(`/internal/slots/${held.lockId}/release`).set(internal).send({}).expect(200);
    await lock(at('08:00')).expect(201);

    expect((await lock(at('10:30'))).body.error.code).toBe('OUTSIDE_WORKING_HOURS');
    expect((await lock('2020-01-06T08:00:00.000Z')).body.error.code).toBe('SLOT_IN_PAST');
    expect(
      (await api.post('/internal/slots/lock').send({ barberId, startsAt: at('08:00'), durationMins: 45 }))
        .status,
    ).toBe(403);
  });

  it('gives the time back when the booking saga asks, once even if asked twice', async () => {
    const held = (await lock(at('08:00')).expect(201)).body.data;
    events.clear();
    const release = testEvent('SlotReleaseRequested', {
      lockId: held.lockId,
      bookingId: randomUUID(),
      reason: 'cancelled',
    });
    const handlers = createEventHandlers(deps);
    expect(await dispatchEvent(handlers, release)).toBe(true);
    expect(await dispatchEvent(handlers, release)).toBe(true);
    expect(events.ofType('SlotReleased')).toEqual([{ lockId: held.lockId, barberId, reason: 'cancelled' }]);
    await lock(at('08:00')).expect(201);
    // a hold this service never had: nothing to do
    await dispatchEvent(
      handlers,
      testEvent('SlotReleaseRequested', {
        lockId: randomUUID(),
        bookingId: randomUUID(),
        reason: 'released',
      }),
    );
  });

  it('holds a recurring series all together or not at all', async () => {
    const weekLater = '2030-10-14T08:00:00.000Z';
    await lock(weekLater).expect(201);
    const series = await api
      .post('/internal/slots/lock-series')
      .set(internal)
      .send({ barberId, startsAt: [at('08:00'), weekLater], durationMins: 45 });
    expect(series.status).toBe(409);
    // the first occurrence wasn't kept either
    await lock(at('08:00')).expect(201);
  });
});
