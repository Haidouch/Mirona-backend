import { startEventing } from '@mirona/shared';
import { createApp } from './app';
import { loadEnv } from './config/env';
import { createDeps } from './container';

async function main(): Promise<void> {
  const env = loadEnv();
  const deps = createDeps(env);
  await deps.db.$queryRaw`SELECT 1`;

  // publishes the account events of the outbox (auth consumes none)
  const eventing = startEventing({
    service: 'auth',
    rabbitmqUrl: env.RABBITMQ_URL,
    logger: deps.logger,
    outbox: { db: deps.db, publisher: deps.events },
  });

  const server = createApp(deps).listen(env.PORT, () =>
    deps.logger.info(`auth-service listening on :${env.PORT}`),
  );
  const shutdown = (signal: string) => {
    deps.logger.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(() => {
      void eventing
        .stop()
        .finally(() =>
          Promise.allSettled([deps.db.$disconnect(), deps.blacklist.close()]).then(() => process.exit(0)),
        );
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
