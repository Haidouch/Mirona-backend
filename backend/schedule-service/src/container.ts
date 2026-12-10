import {
  createAuthMiddleware,
  createLogger,
  createServiceClient,
  createTokenVerifier,
  OutboxEventPublisher,
  transactionOptions,
  type AuthMiddleware,
} from '@mirona/shared';
import type { ScheduleDeps } from './application/schedules';
import type { ScheduleEnv } from './config/env';
import { PrismaClient } from './db';

export function createDeps(env: ScheduleEnv, overrides: Partial<ScheduleDeps> = {}): ScheduleDeps {
  const logger = createLogger('schedule-service', env.LOG_LEVEL);
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL, transactionOptions });
  return {
    db,
    env,
    logger,
    profiles: createServiceClient({
      name: 'profile-service',
      baseUrl: env.PROFILE_SERVICE_URL,
      internalToken: env.INTERNAL_TOKEN,
    }),
    // written to outbox_events with the change, then relayed to RabbitMQ (see server.ts)
    events: new OutboxEventPublisher(db, 'schedule'),
    ...overrides,
  };
}

export function createAuth(env: ScheduleEnv): AuthMiddleware {
  return createAuthMiddleware(
    createTokenVerifier({ jwks: env.AUTH_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }),
  );
}
