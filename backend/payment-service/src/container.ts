import {
  createAuthMiddleware,
  createLogger,
  createServiceClient,
  createTokenVerifier,
  OutboxEventPublisher,
  transactionOptions,
  type AuthMiddleware,
} from '@mirona/shared';
import type { PaymentDeps } from './application/payments';
import type { PaymentEnv } from './config/env';
import { PrismaClient } from './db';
import { StripeGateway, UnconfiguredGateway } from './infrastructure/gateway';

export function createDeps(env: PaymentEnv, overrides: Partial<PaymentDeps> = {}): PaymentDeps {
  const logger = createLogger('payment-service', env.LOG_LEVEL);
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL, transactionOptions });
  return {
    db,
    env,
    logger,
    gateway: env.STRIPE_SECRET_KEY
      ? new StripeGateway(env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET)
      : new UnconfiguredGateway(),
    profiles: createServiceClient({
      name: 'profile-service',
      baseUrl: env.PROFILE_SERVICE_URL,
      internalToken: env.INTERNAL_TOKEN,
    }),
    // written to outbox_events with the change, then relayed to RabbitMQ (see server.ts)
    events: new OutboxEventPublisher(db, 'payment'),
    ...overrides,
  };
}

export function createAuth(env: PaymentEnv): AuthMiddleware {
  return createAuthMiddleware(
    createTokenVerifier({ jwks: env.AUTH_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }),
  );
}
