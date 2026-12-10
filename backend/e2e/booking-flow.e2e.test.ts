import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

// End-to-end through the gateway, against a running stack (spec 9.3 and annex 10.1):
//   E2E_BASE_URL=http://localhost:8080 MAILPIT_URL=http://localhost:8025 npm run test:e2e
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';

interface Response<T = unknown> {
  status: number;
  body: { data: T; meta?: { total: number }; error?: { code: string; message: string } };
}

async function call<T = unknown>(
  method: string,
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response<T>> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(options.token && { authorization: `Bearer ${options.token}` }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}

// events between services are asynchronous: wait until the effect shows
async function eventually<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// the verification code from the e-mail Mailpit caught
async function codeSentTo(email: string): Promise<string> {
  const message = await eventually(async () => {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
    const { messages } = (await res.json()) as { messages: { ID: string }[] };
    return messages[0];
  }, Boolean);
  if (!message) throw new Error(`no e-mail for ${email}`);
  const full = (await (await fetch(`${MAILPIT}/api/v1/message/${message.ID}`)).json()) as { Text: string };
  return full.Text.match(/\b(\d{6})\b/)![1]!;
}

async function signUp(role: 'client' | 'barber') {
  const email = `${role}-${randomUUID().slice(0, 8)}@e2e.test`;
  const password = 'e2e-secret-pass-1';
  expect(
    (await call('POST', '/api/auth/register', { body: { name: `E2E ${role}`, email, password, role } }))
      .status,
  ).toBe(201);
  const verified = await call('POST', '/api/auth/otp/verify', {
    body: { purpose: 'verify_email', identifier: email, code: await codeSentTo(email) },
  });
  expect(verified.status).toBe(200);
  const login = await call<{ accessToken: string; refreshToken: string }>('POST', '/api/auth/login', {
    body: { identifier: email, password },
  });
  expect(login.status).toBe(200);
  return { email, password, ...login.body.data };
}

// next Monday at least two days ahead, as a local date (Africa/Casablanca)
function nextMonday(): string {
  const date = new Date(Date.now() + 2 * 86_400_000);
  while (date.getUTCDay() !== 1) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

describe('full booking flow through the gateway', () => {
  it('signs up, publishes a barber, finds it, books, cancels, revokes and erases', async () => {
    expect((await call('GET', '/health')).status).toBe(200);
    expect((await call('GET', '/internal/users')).status).toBe(404);

    // a barber sets up a profile with a service, a location and hours
    const barber = await signUp('barber');
    const name = `E2E Barber ${randomUUID().slice(0, 6)}`;
    const profile = await call<{ id: string }>('POST', '/api/profiles', {
      token: barber.accessToken,
      body: { type: 'barber', name, tags: ['fade'] },
    });
    expect(profile.status).toBe(201);
    const barberId = profile.body.data.id;
    const service = await call<{ id: string }>('POST', `/api/profiles/${barberId}/services`, {
      token: barber.accessToken,
      body: { category: 'coupe', name: 'Dégradé', durationMins: 30, priceAmount: 80 },
    });
    expect(service.status).toBe(201);
    await call('POST', `/api/profiles/${barberId}/locations`, {
      token: barber.accessToken,
      body: { address: 'Bd Anfa', city: 'Casablanca', lat: 33.59, lon: -7.6 },
    });
    const week = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
      dayOfWeek,
      startTime: '09:00',
      endTime: '18:00',
    }));
    expect(
      (
        await call('PUT', `/api/schedules/${barberId}/hours`, {
          token: barber.accessToken,
          body: { hours: week },
        })
      ).status,
    ).toBe(200);

    // profile-service tells search-service: the barber becomes findable
    const found = await eventually(
      () => call<{ profileId: string }[]>('GET', `/api/search?q=${encodeURIComponent(name)}`),
      (res) => res.body.data?.[0]?.profileId === barberId,
    );
    expect(found.body.data[0]!.profileId).toBe(barberId);

    // a client picks a slot and books it, paying at the salon
    const client = await signUp('client');
    const date = nextMonday();
    const slots = await call<{ slots: { startsAt: string }[] }>(
      'GET',
      `/api/schedules/${barberId}/available?date=${date}&serviceId=${service.body.data.id}`,
    );
    expect(slots.body.data.slots.length).toBeGreaterThan(0);
    const startsAt = slots.body.data.slots[0]!.startsAt;

    const key = randomUUID();
    const booking = await call<{ booking: { id: string; status: string } }>('POST', '/api/bookings', {
      token: client.accessToken,
      headers: { 'idempotency-key': key },
      body: { barberId, serviceId: service.body.data.id, startsAt, paymentMode: 'at_salon' },
    });
    expect(booking.status).toBe(201);
    expect(booking.body.data.booking.status).toBe('confirmed');
    const bookingId = booking.body.data.booking.id;

    // the same request again is the same booking; the slot is gone for everyone else
    const replay = await call<{ booking: { id: string } }>('POST', '/api/bookings', {
      token: client.accessToken,
      headers: { 'idempotency-key': key },
      body: { barberId, serviceId: service.body.data.id, startsAt, paymentMode: 'at_salon' },
    });
    expect(replay.body.data.booking.id).toBe(bookingId);
    const other = await signUp('client');
    const taken = await call('POST', '/api/bookings', {
      token: other.accessToken,
      headers: { 'idempotency-key': randomUUID() },
      body: { barberId, serviceId: service.body.data.id, startsAt, paymentMode: 'at_salon' },
    });
    expect(taken.status).toBe(409);

    // BookingCreated reached profile-service
    const counted = await eventually(
      () => call<{ bookingCount: number }>('GET', `/api/profiles/${barberId}`),
      (res) => res.body.data.bookingCount === 1,
    );
    expect(counted.body.data.bookingCount).toBe(1);

    // online payment: a client secret with Stripe keys, otherwise a clear 503 and the hold released
    const online = await call<{ payment: { clientSecret: string } }>('POST', '/api/bookings', {
      token: other.accessToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        barberId,
        serviceId: service.body.data.id,
        startsAt: slots.body.data.slots[2]!.startsAt,
        paymentMode: 'online',
      },
    });
    if (online.status === 503) {
      expect(online.body.error!.code).toBe('PAYMENTS_UNAVAILABLE');
      const still = await call<{ slots: { startsAt: string }[] }>(
        'GET',
        `/api/schedules/${barberId}/available?date=${date}&serviceId=${service.body.data.id}`,
      );
      expect(still.body.data.slots.map((s) => s.startsAt)).toContain(slots.body.data.slots[2]!.startsAt);
    } else {
      expect(online.body.data.payment.clientSecret).toBeTruthy();
    }

    // the barber sees it in the agenda; the client cancels and the time is free again
    const agenda = await call('GET', `/api/bookings?barberId=${barberId}`, { token: barber.accessToken });
    expect(agenda.body.meta!.total).toBeGreaterThanOrEqual(1);
    const cancelled = await call<{ status: string }>('POST', `/api/bookings/${bookingId}/cancel`, {
      token: client.accessToken,
      body: { reason: 'e2e' },
    });
    expect(cancelled.body.data.status).toBe('cancelled');
    // the booking saga asks schedule-service to free the time, through RabbitMQ
    const again = await eventually(
      () =>
        call<{ slots: { startsAt: string }[] }>(
          'GET',
          `/api/schedules/${barberId}/available?date=${date}&serviceId=${service.body.data.id}`,
        ),
      (res) => res.body.data.slots.some((s) => s.startsAt === startsAt),
    );
    expect(again.body.data.slots.map((s) => s.startsAt)).toContain(startsAt);

    // logout revokes the access token at the gateway at once
    await call('POST', '/api/auth/logout', {
      token: other.accessToken,
      body: { refreshToken: other.refreshToken },
    });
    expect((await call('GET', '/api/bookings', { token: other.accessToken })).status).toBe(401);

    // GDPR: deleting the account cancels the client's upcoming bookings in booking-service
    const second = await call<{ booking: { id: string } }>('POST', '/api/bookings', {
      token: client.accessToken,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        barberId,
        serviceId: service.body.data.id,
        startsAt: slots.body.data.slots[4]!.startsAt,
        paymentMode: 'at_salon',
      },
    });
    expect(second.status).toBe(201);
    expect(
      (
        await call('DELETE', '/api/auth/me', {
          token: client.accessToken,
          body: { password: client.password },
        })
      ).status,
    ).toBe(204);
    const freed = await eventually(
      () =>
        call<{ slots: { startsAt: string }[] }>(
          'GET',
          `/api/schedules/${barberId}/available?date=${date}&serviceId=${service.body.data.id}`,
        ),
      (res) => res.body.data.slots.some((s) => s.startsAt === slots.body.data.slots[4]!.startsAt),
    );
    expect(freed.body.data.slots.map((s) => s.startsAt)).toContain(slots.body.data.slots[4]!.startsAt);
  });
});
