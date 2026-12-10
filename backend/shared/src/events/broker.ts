import { connect, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import type { Logger } from 'pino';
import { EVENT_CONSUMERS, type DomainEvent, type EventType, type ServiceName } from './contracts';
import type { EventSink } from './outbox';
import { dispatchEvent, type EventHandlers } from './publisher';

type Connection = Awaited<ReturnType<typeof connect>>;

export interface RabbitMqOptions {
  url: string;
  logger: Logger;
  // shown in the RabbitMQ management UI
  connectionName: string;
  // prefix of the exchange and queue names; tests use their own so they never touch real queues
  namespace?: string;
  // messages a consumer works on at once; 1 keeps each queue in order (except retried messages)
  prefetch?: number;
  // a failed message waits this long in <queue>.retry, then goes back to its queue
  retryDelayMs?: number;
  // after this many failed attempts a message goes to <queue>.dlq for someone to look at
  maxAttempts?: number;
  onConnected?: () => void;
}

// Names of the exchange and of a service's queues, for its consumer and for operators (management UI, replays).
export const exchangeOf = (namespace = 'mirona') => `${namespace}.events`;
export const queuesOf = (service: ServiceName, namespace = 'mirona') => ({
  main: `${namespace}.${service}`,
  retry: `${namespace}.${service}.retry`,
  dead: `${namespace}.${service}.dlq`,
});

// RabbitMQ topology:
//   exchange mirona.events (topic, durable), routing key = event type
//   per consuming service: queue mirona.<service> bound to the types EVENT_CONSUMERS gives it,
//   mirona.<service>.retry (messages wait there, then dead-letter back to the main queue),
//   mirona.<service>.dlq (messages that kept failing)
// Messages are persistent and publishes are confirmed by the broker. Delivery is at least once.
export class RabbitMqEventBus implements EventSink {
  private connection: Connection | null = null;
  private channel: ConfirmChannel | null = null;
  private generation = 0;
  private closing = false;
  private connecting: Promise<void> | null = null;
  private readonly subscriptions: { service: ServiceName; handlers: EventHandlers }[] = [];

  constructor(private readonly options: RabbitMqOptions) {}

  get connected(): boolean {
    return this.channel !== null;
  }

  private get exchange(): string {
    return exchangeOf(this.options.namespace);
  }

  // Connects in the background and keeps reconnecting: a service starts even when RabbitMQ is down (its
  // events wait in the outbox).
  start(): void {
    this.closing = false;
    this.connecting ??= this.connectLoop();
  }

  // Resolves once connected (tests, scripts).
  async ready(): Promise<void> {
    this.start();
    await this.connecting;
  }

  subscribe(service: ServiceName, handlers: EventHandlers): void {
    const subscription = { service, handlers };
    this.subscriptions.push(subscription);
    if (this.channel) void this.consume(this.channel, subscription);
  }

  async publish(event: DomainEvent): Promise<void> {
    const channel = this.channel;
    if (!channel) throw new Error('RabbitMQ is not connected');
    await new Promise<void>((resolve, reject) => {
      channel.publish(
        this.exchange,
        event.type,
        Buffer.from(JSON.stringify(event)),
        {
          persistent: true,
          contentType: 'application/json',
          messageId: event.id,
          type: event.type,
          appId: event.source,
          timestamp: Math.floor(new Date(event.occurredAt).getTime() / 1000),
          ...(event.correlationId && { correlationId: event.correlationId }),
        },
        (err: unknown) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve()),
      );
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.generation++;
    const { channel, connection } = this;
    this.channel = null;
    this.connection = null;
    await channel?.close().catch(() => undefined);
    await connection?.close().catch(() => undefined);
  }

  private async connectLoop(): Promise<void> {
    const { url, logger, connectionName, prefetch = 1 } = this.options;
    for (let attempt = 1; !this.closing; attempt++) {
      let connection: Connection | null = null;
      try {
        connection = await connect(url, { clientProperties: { connection_name: connectionName } });
        const channel = await connection.createConfirmChannel();
        connection.on('error', (err: unknown) => logger.warn({ err }, 'RabbitMQ connection error'));
        channel.on('error', (err: unknown) => logger.warn({ err }, 'RabbitMQ channel error'));

        await channel.assertExchange(this.exchange, 'topic', { durable: true });
        await channel.prefetch(prefetch);
        for (const subscription of this.subscriptions) await this.consume(channel, subscription);

        // from here on, losing this connection starts a new connection loop
        const generation = ++this.generation;
        const lost = (reason: string) => () => this.onLost(generation, reason);
        connection.on('close', lost('connection closed'));
        channel.on('close', lost('channel closed'));
        this.connection = connection;
        this.channel = channel;
        logger.info({ exchange: this.exchange }, 'connected to RabbitMQ');
        this.connecting = null;
        this.options.onConnected?.();
        return;
      } catch (err) {
        await connection?.close().catch(() => undefined);
        const delay = Math.min(500 * 2 ** attempt, 30_000);
        logger.warn({ err, retryInMs: delay }, 'cannot reach RabbitMQ, retrying');
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  private onLost(generation: number, reason: string): void {
    if (generation !== this.generation || this.closing) return;
    this.generation++;
    this.options.logger.warn({ reason }, 'RabbitMQ connection lost, reconnecting');
    const connection = this.connection;
    this.channel = null;
    this.connection = null;
    void connection?.close().catch(() => undefined);
    this.connecting = this.connectLoop();
  }

  private async consume(
    channel: ConfirmChannel,
    subscription: { service: ServiceName; handlers: EventHandlers },
  ): Promise<void> {
    const { service, handlers } = subscription;
    const { logger, retryDelayMs = 5_000 } = this.options;
    const queues = queuesOf(service, this.options.namespace);
    await channel.assertQueue(queues.main, { durable: true });
    await channel.assertQueue(queues.retry, {
      durable: true,
      arguments: {
        'x-message-ttl': retryDelayMs,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': queues.main,
      },
    });
    await channel.assertQueue(queues.dead, { durable: true });

    const types = (Object.keys(EVENT_CONSUMERS) as EventType[]).filter((type) =>
      EVENT_CONSUMERS[type].includes(service),
    );
    for (const type of types) await channel.bindQueue(queues.main, this.exchange, type);
    const unbound = (Object.keys(handlers) as EventType[]).filter((type) => !types.includes(type));
    if (unbound.length) {
      logger.warn({ types: unbound }, 'handlers for events not routed to this service (see EVENT_CONSUMERS)');
    }

    await channel.consume(queues.main, (message) => {
      if (message) void this.handle(channel, service, handlers, message);
    });
    logger.info({ queue: queues.main, types }, 'consuming events');
  }

  private async handle(
    channel: ConfirmChannel,
    service: ServiceName,
    handlers: EventHandlers,
    message: ConsumeMessage,
  ): Promise<void> {
    const { logger, maxAttempts = 5 } = this.options;
    const queues = queuesOf(service, this.options.namespace);
    let event: DomainEvent | null = null;
    try {
      event = JSON.parse(message.content.toString()) as DomainEvent;
      await dispatchEvent(handlers, event, logger);
      channel.ack(message);
      return;
    } catch (err) {
      const attempts = Number(message.properties.headers?.['x-attempts'] ?? 0) + 1;
      const giveUp = event === null || attempts >= maxAttempts;
      const target = giveUp ? queues.dead : queues.retry;
      const context = { err, event: event?.type, eventId: event?.id, attempts, queue: target };
      try {
        await this.sendTo(channel, target, message, {
          'x-attempts': attempts,
          'x-last-error': String(err).slice(0, 500),
        });
        channel.ack(message);
        if (giveUp)
          logger.error(context, 'event handler kept failing, message moved to the dead-letter queue');
        else logger.warn(context, 'event handler failed, will retry');
      } catch {
        // the channel is gone: the message stays unacknowledged and comes back after the reconnection
      }
    }
  }

  private sendTo(
    channel: ConfirmChannel,
    queue: string,
    message: ConsumeMessage,
    headers: Record<string, unknown>,
  ): Promise<void> {
    const { properties } = message;
    return new Promise<void>((resolve, reject) => {
      channel.sendToQueue(
        queue,
        message.content,
        {
          persistent: true,
          contentType: properties.contentType as string | undefined,
          messageId: properties.messageId as string | undefined,
          type: properties.type as string | undefined,
          appId: properties.appId as string | undefined,
          timestamp: properties.timestamp as number | undefined,
          correlationId: properties.correlationId as string | undefined,
          headers: { ...properties.headers, ...headers },
        },
        (err: unknown) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve()),
      );
    });
  }
}
