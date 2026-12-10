import { startEventing } from '@mirona/shared';
import { createEventHandlers } from './application/consumers';
import { createApp } from './app';
import { loadEnv } from './config/env';
import { createAuth, createDeps } from './container';

async function main(): Promise<void> {
  const env = loadEnv();
  const deps = createDeps(env);
  await deps.db.$queryRaw`SELECT 1`;
  // consumes the profile events (search publishes none)
  const eventing = startEventing({
    service: 'search',
    rabbitmqUrl: env.RABBITMQ_URL,
    logger: deps.logger,
    handlers: createEventHandlers(deps),
  });
  const server = createApp(deps, createAuth(env)).listen(env.PORT, () =>
    deps.logger.info(`search-service listening on :${env.PORT}`),
  );

  const shutdown = (signal: string) => {
    deps.logger.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(
      () => void eventing.stop().finally(() => deps.db.$disconnect().finally(() => process.exit(0))),
    );
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
