import {
  createAuthMiddleware,
  createEmailSender,
  createLogger,
  createServiceClient,
  createSmsSender,
  createTokenVerifier,
  OutboxEventPublisher,
  transactionOptions,
  type AuthMiddleware,
} from '@mirona/shared';
import type { BookingDeps } from './application/deps';
import { httpCatalog, httpDirectory, httpPayments, httpScheduler } from './application/ports';
import type { BookingEnv } from './config/env';
import { PrismaClient } from './db';

export function createDeps(env: BookingEnv, overrides: Partial<BookingDeps> = {}): BookingDeps {
  const logger = createLogger('booking-service', env.LOG_LEVEL);
  const client = (name: string, baseUrl: string) =>
    createServiceClient({ name, baseUrl, internalToken: env.INTERNAL_TOKEN });
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL, transactionOptions });
  return {
    db,
    env,
    logger,
    catalog: httpCatalog(client('profile-service', env.PROFILE_SERVICE_URL)),
    scheduler: httpScheduler(client('schedule-service', env.SCHEDULE_SERVICE_URL)),
    // creating a payment intent calls Stripe: give it more time than the 3 s default
    payments: httpPayments(
      createServiceClient({
        name: 'payment-service',
        baseUrl: env.PAYMENT_SERVICE_URL,
        internalToken: env.INTERNAL_TOKEN,
        timeoutMs: 15_000,
      }),
    ),
    directory: httpDirectory(client('auth-service', env.AUTH_SERVICE_URL)),
    email: createEmailSender(env, logger),
    sms: createSmsSender(env, logger),
    // written to outbox_events with the change, then relayed to RabbitMQ (see server.ts)
    events: new OutboxEventPublisher(db, 'booking'),
    clock: () => new Date(),
    ...overrides,
  };
}

export function createAuth(env: BookingEnv): AuthMiddleware {
  return createAuthMiddleware(
    createTokenVerifier({ jwks: env.AUTH_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }),
  );
}
