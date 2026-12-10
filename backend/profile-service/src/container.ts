import {
  createAuthMiddleware,
  createLogger,
  createServiceClient,
  createTokenVerifier,
  OutboxEventPublisher,
  transactionOptions,
  type AuthMiddleware,
} from '@mirona/shared';
import type { ProfileDeps } from './application/deps';
import type { ProfileEnv } from './config/env';
import { PrismaClient } from './db';
import { NoGeocoder, NominatimGeocoder } from './infrastructure/geocoder';
import { CloudinaryStorage, UnconfiguredStorage } from './infrastructure/media';

export function createDeps(env: ProfileEnv, overrides: Partial<ProfileDeps> = {}): ProfileDeps {
  const logger = createLogger('profile-service', env.LOG_LEVEL);
  const cloudinary =
    env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET
      ? new CloudinaryStorage(
          {
            cloudName: env.CLOUDINARY_CLOUD_NAME,
            apiKey: env.CLOUDINARY_API_KEY,
            apiSecret: env.CLOUDINARY_API_SECRET,
          },
          env.CLOUDINARY_FOLDER,
        )
      : new UnconfiguredStorage();
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL, transactionOptions });
  return {
    db,
    env,
    logger,
    media: cloudinary,
    geocoder: env.GEOCODING_URL ? new NominatimGeocoder(env.GEOCODING_URL) : new NoGeocoder(),
    auth: createServiceClient({
      name: 'auth-service',
      baseUrl: env.AUTH_SERVICE_URL,
      internalToken: env.INTERNAL_TOKEN,
    }),
    // written to outbox_events with the change, then relayed to RabbitMQ (see server.ts)
    events: new OutboxEventPublisher(db, 'profile'),
    ...overrides,
  };
}

export function createAuth(env: ProfileEnv): AuthMiddleware {
  return createAuthMiddleware(
    createTokenVerifier({ jwks: env.AUTH_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }),
  );
}
