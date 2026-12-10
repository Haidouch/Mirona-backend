import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  createAuthMiddleware,
  createTestTokens,
  createTokenVerifier,
  dispatchEvent,
  RecordingEventPublisher,
  testEvent,
  type EventPayloads,
  type EventType,
  type Role,
  type ServiceClient,
} from '@mirona/shared';
import { createApp } from '../src/app';
import { createEventHandlers } from '../src/application/consumers';
import type { ProfileDeps } from '../src/application/deps';
import { loadEnv } from '../src/config/env';
import { createDeps } from '../src/container';
import type { MediaStorage, StoredFile } from '../src/infrastructure/media';

export class FakeStorage implements MediaStorage {
  removed: string[] = [];
  async upload(file: { mimetype: string }): Promise<StoredFile> {
    const id = randomUUID();
    return {
      url: `https://cdn.test/${id}`,
      storageId: id,
      type: file.mimetype.startsWith('video/') ? 'video' : 'image',
    };
  }
  async remove(storageId: string): Promise<void> {
    this.removed.push(storageId);
  }
}

export async function setupProfile() {
  const tokens = await createTestTokens();
  const events = new RecordingEventPublisher();
  const media = new FakeStorage();
  const knownUsers = new Set<string>();
  const auth: ServiceClient = {
    get: async <T>(path: string) => {
      const id = new URL(path, 'http://x').searchParams.get('ids')!;
      return (knownUsers.has(id) ? [{ id, status: 'active' }] : []) as T;
    },
    post: async () => {
      throw new Error('not used');
    },
    patch: async () => {
      throw new Error('not used');
    },
    delete: async () => {
      throw new Error('not used');
    },
  };
  const deps: ProfileDeps = createDeps(loadEnv(), { events, media, auth });
  const middleware = createAuthMiddleware(
    createTokenVerifier({ jwks: tokens.jwks, issuer: tokens.issuer, audience: tokens.audience }),
  );
  const api = request(createApp(deps, middleware));

  const as = async (roles: Role[], userId = randomUUID()) => ({
    userId,
    auth: { Authorization: `Bearer ${await tokens.sign(userId, roles)}` },
  });

  // what the RabbitMQ consumer does with a message (a redelivery reuses the id)
  const handlers = createEventHandlers(deps);
  const deliver = <T extends EventType>(type: T, data: EventPayloads[T], id = randomUUID()) =>
    dispatchEvent(handlers, testEvent(type, data, id));

  const reset = async () => {
    await deps.db.$executeRawUnsafe(
      'TRUNCATE outbox_events, processed_events, client_profiles, completed_bookings, reviews, memberships, media, business_hours, services, locations, profiles CASCADE',
    );
    events.clear();
  };

  return { deps, api, events, media, knownUsers, as, deliver, reset };
}
