import { apiDocsEnabled, createServiceApp, finishApp, type AuthMiddleware } from '@mirona/shared';
import type { Express } from 'express';
import type { PaymentDeps } from './application/payments';
import { apiDocs } from './presentation/docs';
import { createRoutes, mountWebhook } from './presentation/routes';

export function createApp(deps: PaymentDeps, auth: AuthMiddleware): Express {
  const app = createServiceApp({
    name: 'payment-service',
    logger: deps.logger,
    trustProxy: deps.env.TRUST_PROXY,
    corsOrigins: deps.env.CORS_ORIGINS,
    docs: apiDocsEnabled(deps.env) ? apiDocs : undefined,
    ready: async () => {
      await deps.db.$queryRaw`SELECT 1`;
    },
    beforeJson: (instance) => mountWebhook(instance, deps),
  });
  app.use(createRoutes(deps, auth));
  return finishApp(app);
}
