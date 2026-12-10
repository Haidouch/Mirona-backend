import type { Logger } from 'pino';
import type { DomainEvent, EventType } from './contracts';
import type { SqlExecutor } from './publisher';

// Where the relay sends events: RabbitMQ in the services, a fake in tests.
export interface EventSink {
  publish(event: DomainEvent): Promise<void>;
}

// A database client that can open a transaction (any Prisma client).
export interface OutboxDatabase extends SqlExecutor {
  $transaction<R>(fn: (tx: SqlExecutor) => Promise<R>, options?: { timeout?: number }): Promise<R>;
}

interface OutboxRow {
  id: string;
  type: string;
  source: string;
  payload: unknown;
  correlation_id: string | null;
  occurred_at: Date;
}

export interface OutboxRelayOptions {
  db: OutboxDatabase;
  sink: EventSink;
  logger: Logger;
  batchSize?: number;
  // how often committed events are looked for when nobody wakes the relay up
  pollIntervalMs?: number;
  // published rows are kept this long for troubleshooting, then deleted
  retentionHours?: number;
}

// Publishes the events services write to their outbox_events table, oldest first. Rows are claimed with
// FOR UPDATE SKIP LOCKED, so several instances of a service can run a relay at once without sending an event
// twice. A crash between publishing and marking a row sends that event again: consumers are idempotent.
export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;
  private failures = 0;
  private lastCleanup = 0;

  constructor(private readonly options: OutboxRelayOptions) {}

  get started(): boolean {
    return !this.stopped;
  }

  start(): void {
    this.stopped = false;
    this.schedule(0);
  }

  // an event was just written: publish soon instead of at the next poll
  wake(): void {
    if (!this.stopped && this.failures === 0) this.schedule(20);
  }

  // the sink is back (broker reconnected): stop backing off and publish now
  kick(): void {
    this.failures = 0;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }

  // Publishes everything pending (used by start/wake, and directly by tests). Returns how many were sent.
  async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const sent = await this.publishBatch();
      total += sent;
      if (sent < (this.options.batchSize ?? 100)) return total;
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), delayMs);
  }

  private async tick(): Promise<void> {
    this.timer = null;
    if (this.running) {
      // a pass is in progress: run again right after it, in case it missed the newest rows
      await this.running;
      this.schedule(0);
      return;
    }
    this.running = this.pass();
    await this.running;
    this.running = null;
  }

  private async pass(): Promise<void> {
    const { logger, pollIntervalMs = 1000 } = this.options;
    try {
      await this.drain();
      await this.cleanup();
      this.failures = 0;
      this.schedule(pollIntervalMs);
    } catch (err) {
      // the broker is down or the database refused: back off, up to 30 s
      this.failures++;
      const delay = Math.min(pollIntervalMs * 2 ** this.failures, 30_000);
      logger.warn({ err, retryInMs: delay }, 'outbox relay could not publish, will retry');
      this.schedule(delay);
    }
  }

  private async publishBatch(): Promise<number> {
    const { db, sink, batchSize = 100 } = this.options;
    const { sent, error } = await db.$transaction(
      async (tx) => {
        const rows = await tx.$queryRawUnsafe<OutboxRow[]>(
          `SELECT id, type, source, payload, correlation_id, occurred_at
             FROM outbox_events
            WHERE published_at IS NULL
            ORDER BY seq
            LIMIT $1
            FOR UPDATE SKIP LOCKED`,
          batchSize,
        );
        const published: string[] = [];
        for (const row of rows) {
          try {
            await sink.publish(toEvent(row));
          } catch (error) {
            // keep the order: stop at the first failure, note it on the row, and commit what did go out
            await tx.$executeRawUnsafe(
              `UPDATE outbox_events SET attempts = attempts + 1, last_error = $2 WHERE id = $1::uuid`,
              row.id,
              String(error).slice(0, 500),
            );
            await markPublished(tx, published);
            return { sent: published.length, error };
          }
          published.push(row.id);
        }
        await markPublished(tx, published);
        return { sent: published.length, error: null };
      },
      { timeout: 30_000 },
    );
    if (error) throw error;
    return sent;
  }

  // at most once an hour; a failure here never holds up publishing
  private async cleanup(): Promise<void> {
    if (Date.now() - this.lastCleanup < 3_600_000) return;
    this.lastCleanup = Date.now();
    await this.purgePublished().catch((err: unknown) =>
      this.options.logger.warn({ err }, 'outbox cleanup failed, will retry in an hour'),
    );
  }

  // Deletes the rows published more than retentionHours ago. Returns how many.
  async purgePublished(): Promise<number> {
    const { db, retentionHours = 72 } = this.options;
    return db.$executeRawUnsafe(
      `DELETE FROM outbox_events WHERE published_at < now() - make_interval(hours => $1::int)`,
      retentionHours,
    );
  }
}

async function markPublished(tx: SqlExecutor, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.$executeRawUnsafe(
    `UPDATE outbox_events SET published_at = now(), attempts = attempts + 1, last_error = NULL
      WHERE id = ANY($1::uuid[])`,
    ids,
  );
}

function toEvent(row: OutboxRow): DomainEvent {
  return {
    id: row.id,
    type: row.type as EventType,
    source: row.source,
    occurredAt: new Date(row.occurred_at).toISOString(),
    correlationId: row.correlation_id,
    data: (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as DomainEvent['data'],
  };
}

// For each service's PrismaClient: every write that records an event is an interactive transaction, and
// Prisma's default wait for a pool connection (2 s) would turn a busy moment into errors.
export const transactionOptions = { maxWait: 5_000, timeout: 10_000 } as const;
