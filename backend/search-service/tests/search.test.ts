import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAuthMiddleware,
  createTestTokens,
  createTokenVerifier,
  dispatchEvent,
  testEvent,
  type SearchDocument,
  type ServiceClient,
} from '@mirona/shared';
import { createApp } from '../src/app';
import { createEventHandlers } from '../src/application/consumers';
import { loadEnv } from '../src/config/env';
import { createDeps, type SearchServiceDeps } from '../src/container';

const allWeek = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
  dayOfWeek,
  opensAt: '00:00',
  closesAt: '23:59',
}));

const doc = (overrides: Partial<SearchDocument>): SearchDocument => ({
  profileId: randomUUID(),
  type: 'salon',
  name: 'Salon',
  description: null,
  tags: [],
  services: [{ id: randomUUID(), name: 'Coupe', durationMins: 30, priceAmount: 80, priceCurrency: 'MAD' }],
  locations: [{ lat: 33.5899, lon: -7.6039, city: 'Casablanca' }],
  rating: { avg: 4, count: 10 },
  hours: [],
  timezone: 'Africa/Casablanca',
  sponsored: false,
  visible: true,
  ...overrides,
});

const atlas = doc({
  name: 'Salon Atlas',
  description: 'Coiffure homme au centre',
  tags: ['barbe', 'premium'],
  hours: allWeek,
  rating: { avg: 4.8, count: 40 },
});
const degrade = doc({
  type: 'barber',
  name: 'Hamid Dégradé',
  tags: ['fade'],
  services: [
    { id: randomUUID(), name: 'Dégradé américain', durationMins: 30, priceAmount: 60, priceCurrency: 'MAD' },
  ],
});
const rabat = doc({
  name: 'Salon Rabat Prestige',
  locations: [{ lat: 34.0209, lon: -6.8416, city: 'Rabat' }],
  services: [
    { id: randomUUID(), name: 'Soin visage', durationMins: 60, priceAmount: 250, priceCurrency: 'MAD' },
  ],
  rating: { avg: 3.5, count: 4 },
});

let deps: SearchServiceDeps;
let api: ReturnType<typeof request>;
let tokens: Awaited<ReturnType<typeof createTestTokens>>;
let profileDocs: SearchDocument[] = [];

const profiles: ServiceClient = {
  get: async <T>() => profileDocs as T,
  post: async () => undefined as never,
  patch: async () => undefined as never,
  delete: async () => undefined as never,
};

// what the RabbitMQ consumer does with a message from profile-service
function publish(
  type: 'ProfileUpdated' | 'ProfileDeleted',
  data: SearchDocument | { profileId: string },
  occurredAt = new Date(),
) {
  const event = { ...testEvent(type, data as never), occurredAt: occurredAt.toISOString() };
  return dispatchEvent(createEventHandlers(deps), event);
}

beforeAll(async () => {
  tokens = await createTestTokens();
  deps = createDeps(loadEnv(), { profiles });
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
  await deps.db.$executeRawUnsafe('TRUNCATE search_hours, search_locations, search_documents CASCADE');
  for (const document of [atlas, degrade, rabat]) await publish('ProfileUpdated', document);
});
afterAll(() => deps.db.$disconnect());

const names = (res: { body: { data: { name: string }[] } }) => res.body.data.map((r) => r.name);

describe('search', () => {
  it('finds a salon by name at the top (spec 7.8)', async () => {
    const res = await api.get('/search?q=atlas');
    expect(names(res)[0]).toBe('Salon Atlas');
  });

  it('ignores accents and matches word prefixes', async () => {
    expect(names(await api.get('/search?q=degrade'))).toEqual(['Hamid Dégradé']);
    expect(names(await api.get('/search?q=prest'))).toEqual(['Salon Rabat Prestige']);
  });

  it('keeps only profiles within the radius (spec 7.8), nearest first', async () => {
    const near = await api.get('/search?lat=33.59&lon=-7.61&radius=5&sort=distance');
    expect(names(near).sort()).toEqual(['Hamid Dégradé', 'Salon Atlas']);
    expect(near.body.data[0].distanceKm).toBeLessThan(1);

    const wide = await api.get('/search?lat=33.59&lon=-7.61&radius=120');
    expect(wide.body.meta.total).toBe(3);
  });

  it('filters by price, rating, type, tags, service and opening hours', async () => {
    expect(names(await api.get('/search?priceMin=200&priceMax=300'))).toEqual(['Salon Rabat Prestige']);
    expect(names(await api.get('/search?minRating=4.5'))).toEqual(['Salon Atlas']);
    expect(names(await api.get('/search?type=barber'))).toEqual(['Hamid Dégradé']);
    expect(names(await api.get('/search?tags=premium,fade&sort=rating'))).toEqual([
      'Salon Atlas',
      'Hamid Dégradé',
    ]);
    expect(names(await api.get('/search?service=americain'))).toEqual(['Hamid Dégradé']);
    expect(names(await api.get('/search?openNow=true'))).toEqual(['Salon Atlas']);
  });

  it('puts sponsored profiles first and returns facets (spec 7.3, 7.7)', async () => {
    await publish('ProfileUpdated', { ...rabat, sponsored: true });
    const res = await api.get('/search');
    expect(names(res)[0]).toBe('Salon Rabat Prestige');
    expect(res.body.facets.types).toEqual([
      { value: 'salon', count: 2 },
      { value: 'barber', count: 1 },
    ]);
    expect(res.body.facets.priceFrom).toEqual([
      { value: '50-100', count: 2 },
      { value: '200+', count: 1 },
    ]);
  });

  it('suggests names, tags and services while typing', async () => {
    const res = await api.get('/search/autocomplete?q=sal');
    expect(res.body.data.profiles.map((p: { name: string }) => p.name)).toEqual([
      'Salon Atlas',
      'Salon Rabat Prestige',
    ]);
    expect((await api.get('/search/autocomplete?q=deg')).body.data.services).toEqual(['Dégradé américain']);
  });

  it('treats search text as data, never as SQL', async () => {
    const res = await api.get(`/search?q=${encodeURIComponent("'; DROP TABLE search_documents; --")}`);
    expect(res.status).toBe(200);
    expect((await api.get('/search')).body.meta.total).toBe(3);
  });
});

describe('index maintenance', () => {
  it('follows profile events: hidden or deleted profiles leave the index', async () => {
    await publish('ProfileUpdated', { ...atlas, visible: false });
    await publish('ProfileDeleted', { profileId: degrade.profileId });
    expect(names(await api.get('/search'))).toEqual(['Salon Rabat Prestige']);
  });

  it('ignores a profile state older than the one indexed (a retried event arriving late)', async () => {
    const now = Date.now();
    expect(await publish('ProfileUpdated', { ...rabat, name: 'Rabat v2' }, new Date(now + 2_000))).toBe(true);
    expect(await publish('ProfileUpdated', { ...rabat, name: 'Rabat v1' }, new Date(now + 1_000))).toBe(true);
    expect(names(await api.get('/search?q=rabat'))).toEqual(['Rabat v2']);
    // and a hidden-profile state that is older does not take the newer one out
    await publish('ProfileUpdated', { ...rabat, visible: false }, new Date(now + 1_500));
    expect(names(await api.get('/search?q=rabat'))).toEqual(['Rabat v2']);
  });

  it('rebuilds the index from profile-service, for admins only', async () => {
    profileDocs = [atlas, { ...rabat, name: 'Salon Rabat Renamed' }];
    const client = { Authorization: `Bearer ${await tokens.sign(randomUUID(), ['client'])}` };
    const admin = { Authorization: `Bearer ${await tokens.sign(randomUUID(), ['admin'])}` };
    expect((await api.post('/search/reindex').set(client)).status).toBe(403);

    const res = await api.post('/search/reindex').set(admin);
    expect(res.body.data).toEqual({ indexed: 2, removed: 1 });
    expect(names(await api.get('/search?sort=rating'))).toEqual(['Salon Atlas', 'Salon Rabat Renamed']);
  });
});
