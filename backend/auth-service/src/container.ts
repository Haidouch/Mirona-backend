import { createHash } from 'node:crypto';
import { PrismaClient } from './db';
import {
  createEmailSender,
  createLogger,
  createSmsSender,
  OutboxEventPublisher,
  transactionOptions,
} from '@mirona/shared';
import type { AuthDeps } from './application/deps';
import type { AuthEnv } from './config/env';
import { MemoryTokenBlacklist, RedisTokenBlacklist } from './infrastructure/blacklist';
import { SecretBox } from './infrastructure/crypto';
import { DisabledGoogleVerifier, GoogleIdTokenVerifier } from './infrastructure/google';
import { TokenSigner } from './infrastructure/signer';

// The composition root: the only place that picks concrete implementations.
export function createDeps(env: AuthEnv, overrides: Partial<AuthDeps> = {}): AuthDeps {
  const logger = createLogger('auth-service', env.LOG_LEVEL);
  const encryptionKey = env.MFA_ENCRYPTION_KEY
    ? Buffer.from(env.MFA_ENCRYPTION_KEY, 'base64')
    : // development only (production requires MFA_ENCRYPTION_KEY): stable across restarts
      createHash('sha256').update(`mfa:${env.INTERNAL_TOKEN}`).digest();

  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL, transactionOptions });
  return {
    db,
    env,
    logger,
    signer: new TokenSigner({
      privateKeyPem: env.JWT_PRIVATE_KEY,
      keyId: env.JWT_KEY_ID,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      accessTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
    }),
    blacklist: env.REDIS_URL ? new RedisTokenBlacklist(env.REDIS_URL) : new MemoryTokenBlacklist(),
    google: env.GOOGLE_CLIENT_ID
      ? new GoogleIdTokenVerifier(env.GOOGLE_CLIENT_ID)
      : new DisabledGoogleVerifier(),
    email: createEmailSender(env, logger),
    sms: createSmsSender(env, logger),
    secrets: new SecretBox(encryptionKey),
    // written to outbox_events with the change, then relayed to RabbitMQ (see server.ts)
    events: new OutboxEventPublisher(db, 'auth'),
    ...overrides,
  };
}
