import { startEventing } from '@mirona/shared';
import { createEventHandlers } from './application/consumers';
import { sweepExpiredLocks } from './application/schedules';
import { createApp } from './app';
import { loadEnv } from './config/env';
import { createAuth, createDeps } from './container';

async function main(): Promise<void> {
  const env = loadEnv();
  const deps = createDeps(env);
  await deps.db.$queryRaw`SELECT 1`;
  // publishes the slot events, and releases the holds the booking saga asks for
  const eventing = startEventing({
    service: 'schedule',
    rabbitmqUrl: env.RABBITMQ_URL,
    logger: deps.logger,
    outbox: { db: deps.db, publisher: deps.events },
    handlers: createEventHandlers(deps),
  });
  const server = createApp(deps, createAuth(env)).listen(env.PORT, () =>
    deps.logger.info(`schedule-service listening on :${env.PORT}`),
  );

  // releases holds whose payment never came (spec 5.7)
  const sweeper = setInterval(() => {
    sweepExpiredLocks(deps).catch((err: unknown) => deps.logger.error({ err }, 'lock sweep failed'));
  }, env.SWEEP_INTERVAL_MS);

  const shutdown = (signal: string) => {
    deps.logger.info({ signal }, 'shutting down');
    clearInterval(sweeper);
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
