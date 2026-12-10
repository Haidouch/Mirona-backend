import {
  createAuthMiddleware,
  createLogger,
  createServiceClient,
  createTokenVerifier,
  transactionOptions,
  type AuthMiddleware,
} from '@mirona/shared';
import type { SearchDeps } from './application/indexer';
import type { SearchEnv } from './config/env';
import { PrismaClient } from './db';

export type SearchServiceDeps = SearchDeps & { env: SearchEnv };

export function createDeps(env: SearchEnv, overrides: Partial<SearchServiceDeps> = {}): SearchServiceDeps {
  return {
    db: new PrismaClient({ datasourceUrl: env.DATABASE_URL, transactionOptions }),
    env,
    logger: createLogger('search-service', env.LOG_LEVEL),
    // a reindex reads many pages: more time than the 3 s default
    profiles: createServiceClient({
      name: 'profile-service',
      baseUrl: env.PROFILE_SERVICE_URL,
      internalToken: env.INTERNAL_TOKEN,
      timeoutMs: 15_000,
    }),
    ...overrides,
  };
}

export function createAuth(env: SearchEnv): AuthMiddleware {
  return createAuthMiddleware(
    createTokenVerifier({ jwks: env.AUTH_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }),
  );
}
