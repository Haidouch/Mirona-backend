import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupProfile } from './helpers';

let t: Awaited<ReturnType<typeof setupProfile>>;

beforeAll(async () => {
  t = await setupProfile();
});
beforeEach(() => t.reset());
afterAll(() => t.deps.db.$disconnect());

const casablanca = { address: '12 Bd Anfa', city: 'Casablanca', lat: 33.5899, lon: -7.6039 };

async function barberWithService() {
  const barber = await t.as(['barber']);
  const profile = (
    await t.api
      .post('/profiles')
      .set(barber.auth)
      .send({ type: 'barber', name: 'Hamid Cuts', tags: ['fade'] })
      .expect(201)
  ).body.data;
  const service = (
    await t.api
      .post(`/profiles/${profile.id}/services`)
      .set(barber.auth)
      .send({ category: 'coupe', name: 'Dégradé', durationMins: 30, priceAmount: 80 })
      .expect(201)
  ).body.data;
  return { barber, profile, service };
}

describe('profiles', () => {
  it('lets a barber create a profile and add a service with duration and price (spec 4.8)', async () => {
    const { profile, service } = await barberWithService();
    expect(service).toMatchObject({ durationMins: 30, price: { amount: 80, currency: 'MAD' } });

    const doc = t.events.ofType('ProfileUpdated').at(-1)!;
    expect(doc).toMatchObject({
      profileId: profile.id,
      visible: true,
      services: [{ name: 'Dégradé', priceAmount: 80 }],
    });
  });

  it('matches the profile type to the account role, one barber profile per account', async () => {
    const client = await t.as(['client']);
    const barber = await t.as(['barber']);
    expect(
      (await t.api.post('/profiles').set(client.auth).send({ type: 'barber', name: 'X Y' })).status,
    ).toBe(403);
    expect((await t.api.post('/profiles').set(barber.auth).send({ type: 'salon', name: 'X Y' })).status).toBe(
      403,
    );
    await t.api.post('/profiles').set(barber.auth).send({ type: 'barber', name: 'First' }).expect(201);
    expect(
      (await t.api.post('/profiles').set(barber.auth).send({ type: 'barber', name: 'Second' })).status,
    ).toBe(409);
  });

  it('links an admin-created profile only to an existing user (spec 4.7)', async () => {
    const admin = await t.as(['admin']);
    const unknown = await t.api
      .post('/profiles')
      .set(admin.auth)
      .send({ type: 'salon', name: 'Salon', ownerUserId: randomUUID() });
    expect(unknown.body.error.code).toBe('UNKNOWN_USER');

    const ownerId = randomUUID();
    t.knownUsers.add(ownerId);
    const ok = await t.api
      .post('/profiles')
      .set(admin.auth)
      .send({ type: 'salon', name: 'Salon', ownerUserId: ownerId });
    expect(ok.body.data.ownerUserId).toBe(ownerId);
  });

  it('validates prices: currency code and at most two decimals', async () => {
    const { barber, profile } = await barberWithService();
    const send = (body: object) =>
      t.api
        .post(`/profiles/${profile.id}/services`)
        .set(barber.auth)
        .send({ category: 'barbe', name: 'Taille', durationMins: 20, ...body });
    expect((await send({ priceAmount: 50, priceCurrency: 'dirham' })).status).toBe(400);
    expect((await send({ priceAmount: 50.123 })).status).toBe(400);
    expect((await send({ priceAmount: -5 })).status).toBe(400);
    expect((await send({ priceAmount: 49.99, priceCurrency: 'eur' })).body.data.price).toEqual({
      amount: 49.99,
      currency: 'EUR',
    });
  });

  it('keeps private profiles away from everyone but the owner', async () => {
    const { barber, profile } = await barberWithService();
    await t.api.patch(`/profiles/${profile.id}`).set(barber.auth).send({ visibility: 'private' });
    expect((await t.api.get(`/profiles/${profile.id}`)).status).toBe(404);
    expect((await t.api.get(`/profiles/${profile.id}`).set(barber.auth)).status).toBe(200);
    expect(t.events.ofType('ProfileUpdated').at(-1)!.visible).toBe(false);
  });

  it('finds nearby profiles by location (spec 4.8)', async () => {
    const { barber, profile } = await barberWithService();
    await t.api.post(`/profiles/${profile.id}/locations`).set(barber.auth).send(casablanca).expect(201);

    const other = await t.as(['barber']);
    const rabat = (
      await t.api.post('/profiles').set(other.auth).send({ type: 'barber', name: 'Rabat Barber' })
    ).body.data;
    await t.api
      .post(`/profiles/${rabat.id}/locations`)
      .set(other.auth)
      .send({ address: 'Agdal', city: 'Rabat', lat: 34.0, lon: -6.85 })
      .expect(201);

    const near = await t.api.get('/profiles?lat=33.59&lon=-7.61&radiusKm=5');
    expect(near.body.data.map((p: { id: string }) => p.id)).toEqual([profile.id]);
  });

  it('requires coordinates when no geocoder is configured, and rejects overlapping hours', async () => {
    const { barber, profile } = await barberWithService();
    expect(
      (await t.api.post(`/profiles/${profile.id}/locations`).set(barber.auth).send({ address: 'Somewhere' }))
        .status,
    ).toBe(400);
    const overlap = [
      { dayOfWeek: 1, opensAt: '09:00', closesAt: '13:00' },
      { dayOfWeek: 1, opensAt: '12:00', closesAt: '18:00' },
    ];
    expect((await t.api.put(`/profiles/${profile.id}/hours`).set(barber.auth).send(overlap)).status).toBe(
      400,
    );
    const week = [1, 2, 3, 4, 5].map((day) => ({ dayOfWeek: day, opensAt: '09:00', closesAt: '19:00' }));
    await t.api.put(`/profiles/${profile.id}/hours`).set(barber.auth).send(week);
  });

  it('uploads media up to 5 MB (spec 4.9)', async () => {
    const { barber, profile } = await barberWithService();
    const small = await t.api
      .post(`/profiles/${profile.id}/media`)
      .set(barber.auth)
      .attach('file', Buffer.alloc(1024), { filename: 'cut.jpg', contentType: 'image/jpeg' });
    expect(small.status).toBe(201);
    const big = await t.api
      .post(`/profiles/${profile.id}/media`)
      .set(barber.auth)
      .attach('file', Buffer.alloc(5 * 1024 * 1024 + 1), { filename: 'big.jpg', contentType: 'image/jpeg' });
    expect(big.status).toBe(413);
    const pdf = await t.api
      .post(`/profiles/${profile.id}/media`)
      .set(barber.auth)
      .attach('file', Buffer.alloc(10), { filename: 'a.pdf', contentType: 'application/pdf' });
    expect(pdf.status).toBe(400);
  });

  it('lets a salon invite barbers and lists them as performers of its services', async () => {
    const owner = await t.as(['salon']);
    const salon = (await t.api.post('/profiles').set(owner.auth).send({ type: 'salon', name: 'Salon Atlas' }))
      .body.data;
    const service = (
      await t.api
        .post(`/profiles/${salon.id}/services`)
        .set(owner.auth)
        .send({ category: 'coupe', name: 'Coupe', durationMins: 45, priceAmount: 120 })
    ).body.data;
    const { barber, profile } = await barberWithService();

    await t.api
      .post(`/profiles/${salon.id}/members`)
      .set(owner.auth)
      .send({ barberId: profile.id })
      .expect(201);
    expect(
      (await t.api.post(`/profiles/${salon.id}/members/${profile.id}/accept`).set(owner.auth)).status,
    ).toBe(403);
    await t.api.post(`/profiles/${salon.id}/members/${profile.id}/accept`).set(barber.auth);

    expect((await t.api.get(`/profiles/${salon.id}`)).body.data.barbers).toEqual([
      { id: profile.id, name: 'Hamid Cuts' },
    ]);
    const info = await t.api
      .get(`/internal/services/${service.id}`)
      .set('x-internal-token', t.deps.env.INTERNAL_TOKEN);
    expect(info.body.data).toMatchObject({
      barberIds: [profile.id],
      profile: { type: 'salon', bookingRules: { fullRefundHours: 24 } },
    });
  });
});

describe('reviews and events', () => {
  it('lets only the client of a completed booking review it, once', async () => {
    const { profile } = await barberWithService();
    const client = await t.as(['client']);
    const bookingId = randomUUID();
    const review = { bookingId, rating: 4, comment: 'Très bien' };

    expect((await t.api.post(`/profiles/${profile.id}/reviews`).set(client.auth).send(review)).status).toBe(
      403,
    );

    const completed = {
      bookingId,
      userId: client.userId,
      barberId: profile.id,
      salonId: null,
      serviceId: randomUUID(),
      startsAt: '',
      endsAt: '',
      status: 'completed' as const,
      priceAmount: 80,
      priceCurrency: 'MAD',
    };
    await t.deliver('BookingCompleted', completed);
    await t.api.post(`/profiles/${profile.id}/reviews`).set(client.auth).send(review).expect(201);
    expect((await t.api.post(`/profiles/${profile.id}/reviews`).set(client.auth).send(review)).status).toBe(
      409,
    );
    expect((await t.api.get(`/profiles/${profile.id}`)).body.data.rating).toEqual({ avg: 4, count: 1 });
  });

  it('counts a booking once even when the event is delivered twice', async () => {
    const { profile } = await barberWithService();
    const booking = {
      bookingId: randomUUID(),
      userId: randomUUID(),
      barberId: profile.id,
      salonId: null,
      serviceId: randomUUID(),
      startsAt: '',
      endsAt: '',
      status: 'provisional' as const,
      priceAmount: 80,
      priceCurrency: 'MAD',
    };
    const eventId = randomUUID();
    await t.deliver('BookingCreated', booking, eventId);
    await t.deliver('BookingCreated', booking, eventId);
    expect((await t.api.get(`/profiles/${profile.id}`)).body.data.bookingCount).toBe(1);
  });

  it('hides a suspended owner and erases a deleted one (GDPR)', async () => {
    const { barber, profile } = await barberWithService();
    await t.deliver('UserSuspended', { userId: barber.userId, reason: null });
    expect((await t.api.get(`/profiles/${profile.id}`)).status).toBe(404);

    await t.deliver('UserReactivated', { userId: barber.userId });
    expect((await t.api.get(`/profiles/${profile.id}`)).status).toBe(200);

    await t.deliver('UserDeleted', { userId: barber.userId });
    expect((await t.api.get(`/profiles/${profile.id}`).set(barber.auth)).status).toBe(404);
    expect(t.events.ofType('ProfileDeleted')).toEqual([{ profileId: profile.id }]);
  });

  it('creates the client profile when a client signs up', async () => {
    const userId = randomUUID();
    await t.deliver('UserCreated', {
      userId,
      roles: ['client'],
      name: 'Sara',
      email: 'sara@mail.test',
      phone: null,
    });
    const client = await t.as(['client'], userId);
    expect((await t.api.get('/profiles/me/client').set(client.auth)).body.data).toMatchObject({
      name: 'Sara',
    });
  });
});
