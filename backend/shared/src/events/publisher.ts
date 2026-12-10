import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { currentRequestId, runWithContext } from '../context';
import type { DomainEvent, EventPayloads, EventType, ServiceName } from './contracts';

// What the outbox needs from a database client: a Prisma client, or the transaction client Prisma hands to
// `$transaction(async (tx) => ...)`. Each service's Prisma client fits it as is.
export interface SqlExecutor {
  $executeRawUnsafe(query: string, ...values: unknown[]): PromiseLike<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): PromiseLike<T>;
}

export interface EventPublisher {
  // Records the event. Given the transaction that changes the data, the event is committed (or rolled back)
  // with it: nothing is announced that didn't happen, and nothing that happened goes unannounced.
  publish<T extends EventType>(type: T, data: EventPayloads[T], tx?: SqlExecutor): Promise<void>;
}

export function createEvent<T extends EventType>(
  source: ServiceName,
  type: T,
  data: EventPayloads[T],
): DomainEvent<T> {
  return {
    id: randomUUID(),
    type,
    source,
    occurredAt: new Date().toISOString(),
    correlationId: currentRequestId() ?? null,
    data,
  };
}

// Transactional outbox: the event is a row of outbox_events, written by the caller's transaction. The relay
// (outbox.ts) publishes committed rows to RabbitMQ, so a broker outage delays events but never loses them.
export class OutboxEventPublisher implements EventPublisher {
  // called after each write, so the relay can publish without waiting for its next poll
  onRecorded?: () => void;

  constructor(
    private readonly db: SqlExecutor,
    private readonly source: ServiceName,
  ) {}

  async publish<T extends EventType>(
    type: T,
    data: EventPayloads[T],
    tx: SqlExecutor = this.db,
  ): Promise<void> {
    const event = createEvent(this.source, type, data);
    await tx.$executeRawUnsafe(
      `INSERT INTO outbox_events (id, type, source, payload, correlation_id, occurred_at)
       VALUES ($1::uuid, $2, $3, $4::jsonb, $5, $6::timestamptz)`,
      event.id,
      event.type,
      event.source,
      JSON.stringify(event.data),
      event.correlationId,
      event.occurredAt,
    );
    this.onRecorded?.();
  }
}

// Collects events instead of recording them (tests).
export class RecordingEventPublisher implements EventPublisher {
  readonly events: { type: EventType; data: unknown }[] = [];

  async publish<T extends EventType>(type: T, data: EventPayloads[T]): Promise<void> {
    this.events.push({ type, data });
  }

  ofType<T extends EventType>(type: T): EventPayloads[T][] {
    return this.events.filter((event) => event.type === type).map((event) => event.data as EventPayloads[T]);
  }

  clear(): void {
    this.events.length = 0;
  }
}

export type EventHandlers = {
  [T in EventType]?: (event: DomainEvent<T>) => Promise<void>;
};

// Runs the handler for one event, with the request id of the request that caused it (logs and calls to other
// services carry it). Delivery is at least once: handlers must be idempotent. Returns false when this service
// has no handler for the type.
export async function dispatchEvent(
  handlers: EventHandlers,
  event: DomainEvent,
  logger?: Logger,
): Promise<boolean> {
  const handler = handlers[event.type] as ((event: DomainEvent) => Promise<void>) | undefined;
  if (!handler) {
    logger?.debug({ event: event.type, eventId: event.id }, 'event ignored');
    return false;
  }
  await runWithContext({ requestId: event.correlationId ?? event.id }, () => handler(event));
  return true;
}

// Builds a complete event, for tests that feed handlers directly.
export function testEvent<T extends EventType>(type: T, data: EventPayloads[T], id: string = randomUUID()) {
  return { id, type, source: 'test', occurredAt: new Date().toISOString(), correlationId: null, data };
}
