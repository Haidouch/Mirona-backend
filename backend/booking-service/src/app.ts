import { apiDocsEnabled, createServiceApp, finishApp, type AuthMiddleware } from '@mirona/shared';
import type { Express } from 'express';
import type { BookingDeps } from './application/deps';
import { apiDocs } from './presentation/docs';
import { createRoutes } from './presentation/routes';

export function createApp(deps: BookingDeps, auth: AuthMiddleware): Express {
  const app = createServiceApp({
    name: 'booking-service',
    logger: deps.logger,
    trustProxy: deps.env.TRUST_PROXY,
    corsOrigins: deps.env.CORS_ORIGINS,
    docs: apiDocsEnabled(deps.env) ? apiDocs : undefined,
    ready: async () => {
      await deps.db.$queryRaw`SELECT 1`;
    },
  });
  app.use(createRoutes(deps, auth));
  return finishApp(app);
}
