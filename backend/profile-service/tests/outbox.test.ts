import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OutboxEventPublisher,
  OutboxRelay,
  runWithContext,
  type AuthUser,
  type DomainEvent,
} from '@mirona/shared';
import * as catalog from '../src/application/catalog';
import type { ProfileDeps } from '../src/application/deps';
import * as profiles from '../src/application/profiles';
import { setupProfile } from './helpers';

// With the real publisher: an event is written in the same transaction as the change it describes.
let t: Awaited<ReturnType<typeof setupProfile>>;
let deps: ProfileDeps;

beforeAll(async () => {
  t = await setupProfile();
  deps = { ...t.deps, events: new OutboxEventPublisher(t.deps.db, 'profile') };
});
beforeEach(() => t.reset());
afterAll(() => t.deps.db.$disconnect());

const outbox = () =>
  t.deps.db.outboxEvent.findMany({
    orderBy: { seq: 'asc' },
    select: { type: true, payload: true, correlationId: true },
  });

describe('transactional outbox', () => {
  it('records the event with the change, tagged with the request id', async () => {
    const owner: AuthUser = { id: randomUUID(), roles: ['barber'], tokenId: randomUUID() };
    const profile = await runWithContext({ requestId: 'req-42' }, () =>
      profiles.createProfile(deps, owner, { type: 'barber', name: 'Hamid Cuts' } as never),
    );
    const events = await outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'ProfileUpdated',
      correlationId: 'req-42',
      payload: { profileId: profile.id, name: 'Hamid Cuts' },
    });
  });

  it('records nothing when the change fails', async () => {
    const owner: AuthUser = { id: randomUUID(), roles: ['barber'], tokenId: randomUUID() };
    const profile = await profiles.createProfile(deps, owner, { type: 'barber', name: 'Hamid' } as never);
    const before = (await outbox()).length;

    // the service doesn't exist: the transaction rolls back, the event with it
    await expect(catalog.removeService(deps, owner, profile.id, randomUUID())).rejects.toMatchObject({
      status: 404,
    });
    expect(await outbox()).toHaveLength(before);
  });

  it('relays the events in order, marks them, then purges them after the retention', async () => {
    const owner: AuthUser = { id: randomUUID(), roles: ['barber'], tokenId: randomUUID() };
    const first = await profiles.createProfile(deps, owner, { type: 'barber', name: 'One' } as never);
    await profiles.updateProfile(deps, owner, first.id, { name: 'One, renamed' } as never);

    const sent: DomainEvent[] = [];
    const relay = new OutboxRelay({
      db: t.deps.db,
      sink: { publish: async (event) => void sent.push(event) },
      logger: t.deps.logger,
      retentionHours: 0,
    });
    expect(await relay.drain()).toBe(2);
    expect(sent.map((e) => (e.data as { name: string }).name)).toEqual(['One', 'One, renamed']);
    expect(sent[0]).toMatchObject({ type: 'ProfileUpdated', source: 'profile' });
    expect(await relay.drain()).toBe(0);
    expect(await t.deps.db.outboxEvent.count({ where: { publishedAt: null } })).toBe(0);

    expect(await relay.purgePublished()).toBe(2);
    expect(await outbox()).toHaveLength(0);
  });
});
