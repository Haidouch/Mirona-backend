import { randomUUID } from 'node:crypto';
import { connect } from 'amqplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../logger';
import { exchangeOf, queuesOf, RabbitMqEventBus } from './broker';
import type { DomainEvent } from './contracts';
import { createEvent } from './publisher';

// Against a real RabbitMQ, e.g. the one of infra/docker-compose.dev.yml:
//   RABBITMQ_TEST_URL=amqp://mirona:<RABBITMQ_PASSWORD>@localhost:5672 npm test -w @mirona/shared
// Skipped without it. It uses its own exchange and queues and deletes them afterwards.
const url = process.env.RABBITMQ_TEST_URL;
const namespace = `mirona-test-${randomUUID().slice(0, 8)}`;
const logger = createLogger('test', 'silent');

const until = async (check: () => boolean | Promise<boolean>, timeoutMs = 8_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe.skipIf(!url)('RabbitMQ event bus', () => {
  const received: DomainEvent[] = [];
  let attemptsOfFlaky = 0;
  let bus: RabbitMqEventBus;

  beforeAll(async () => {
    bus = new RabbitMqEventBus({
      url: url!,
      logger,
      connectionName: 'shared-tests',
      namespace,
      retryDelayMs: 100,
      maxAttempts: 3,
    });
    // booking consumes the payment results (see EVENT_CONSUMERS)
    bus.subscribe('booking', {
      PaymentSucceeded: async (event) => {
        received.push(event);
      },
      PaymentFailed: async (event) => {
        if (event.data.reason === 'flaky' && ++attemptsOfFlaky < 2) throw new Error('not yet');
        if (event.data.reason === 'broken') throw new Error('always fails');
        received.push(event);
      },
    });
    await bus.ready();
  });

  afterAll(async () => {
    await bus?.close();
    if (!url) return;
    const connection = await connect(url);
    const channel = await connection.createChannel();
    const queues = queuesOf('booking', namespace);
    for (const queue of [queues.main, queues.retry, queues.dead]) await channel.deleteQueue(queue);
    await channel.deleteExchange(exchangeOf(namespace));
    await connection.close();
  });

  it('routes an event to the queue of the service that consumes it, envelope included', async () => {
    const event = createEvent('payment', 'PaymentSucceeded', {
      paymentId: randomUUID(),
      bookingId: randomUUID(),
      amount: 120,
      currency: 'MAD',
    });
    await bus.publish(event);
    await until(() => received.some((e) => e.id === event.id));
    expect(received.find((e) => e.id === event.id)).toEqual(event);
  });

  it('retries a failed message after the retry delay', async () => {
    const event = createEvent('payment', 'PaymentFailed', {
      paymentId: randomUUID(),
      bookingId: randomUUID(),
      reason: 'flaky',
    });
    await bus.publish(event);
    await until(() => received.some((e) => e.id === event.id));
    expect(attemptsOfFlaky).toBe(2);
  });

  it('moves a message that keeps failing to the dead-letter queue, with its attempts and error', async () => {
    const event = createEvent('payment', 'PaymentFailed', {
      paymentId: randomUUID(),
      bookingId: randomUUID(),
      reason: 'broken',
    });
    await bus.publish(event);

    const connection = await connect(url!);
    const channel = await connection.createChannel();
    const { dead } = queuesOf('booking', namespace);
    let message: Awaited<ReturnType<typeof channel.get>> = false;
    await until(async () => {
      message = await channel.get(dead, { noAck: true });
      return message !== false;
    });
    await connection.close();

    const dlq = message as unknown as { content: Buffer; properties: { headers: Record<string, unknown> } };
    expect(JSON.parse(dlq.content.toString()).id).toBe(event.id);
    expect(dlq.properties.headers['x-attempts']).toBe(3);
    expect(dlq.properties.headers['x-last-error']).toBe('Error: always fails');
  });
});
