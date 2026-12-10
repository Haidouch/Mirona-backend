import { startEventing } from '@mirona/shared';
import { createEventHandlers, runSweeps } from './application/automation';
import { createApp } from './app';
import { loadEnv } from './config/env';
import { createAuth, createDeps } from './container';

async function main(): Promise<void> {
  const env = loadEnv();
  const deps = createDeps(env);
  await deps.db.$queryRaw`SELECT 1`;
  // publishes the booking events and the saga's commands; consumes payment results and account deletions
  const eventing = startEventing({
    service: 'booking',
    rabbitmqUrl: env.RABBITMQ_URL,
    logger: deps.logger,
    outbox: { db: deps.db, publisher: deps.events },
    handlers: createEventHandlers(deps),
  });
  const server = createApp(deps, createAuth(env)).listen(env.PORT, () =>
    deps.logger.info(`booking-service listening on :${env.PORT}`),
  );

  // expired payment holds, unanswered requests and reminders (spec 6.3)
  const sweeper = setInterval(() => {
    runSweeps(deps).catch((err: unknown) => deps.logger.error({ err }, 'booking sweep failed'));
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
