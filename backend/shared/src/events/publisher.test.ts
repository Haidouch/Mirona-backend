import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { currentRequestId, runWithContext } from '../context';
import { createLogger } from '../logger';
import type { DomainEvent } from './contracts';
import { OutboxRelay, type EventSink, type OutboxDatabase } from './outbox';
import { dispatchEvent, OutboxEventPublisher, testEvent, type SqlExecutor } from './publisher';

const logger = createLogger('test', 'silent');

interface Row {
  id: string;
  seq: number;
  type: string;
  source: string;
  payload: string;
  correlation_id: string | null;
  occurred_at: string;
  published_at: Date | null;
  attempts: number;
  last_error: string | null;
}

// outbox_events in memory: understands the few statements the publisher and the relay send
class FakeOutboxDb implements OutboxDatabase {
  rows: Row[] = [];
  private seq = 0;

  async $transaction<R>(fn: (tx: SqlExecutor) => Promise<R>): Promise<R> {
    const before = structuredClone(this.rows);
    try {
      return await fn(this);
    } catch (error) {
      this.rows = before;
      throw error;
    }
  }

  async $queryRawUnsafe<T>(query: string, limit: unknown): Promise<T> {
    expect(query).toContain('FOR UPDATE SKIP LOCKED');
    const pending = this.rows.filter((row) => !row.published_at).sort((a, b) => a.seq - b.seq);
    return pending.slice(0, Number(limit)) as T;
  }

  async $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> {
    if (query.includes('INSERT INTO outbox_events')) {
      const [id, type, source, payload, correlation_id, occurred_at] = values as string[];
      this.rows.push({
        id: id!,
        seq: ++this.seq,
        type: type!,
        source: source!,
        payload: payload!,
        correlation_id: correlation_id ?? null,
        occurred_at: occurred_at!,
        published_at: null,
        attempts: 0,
        last_error: null,
      });
      return 1;
    }
    if (query.includes('SET published_at = now()')) {
      const ids = values[0] as string[];
      for (const row of this.rows.filter((r) => ids.includes(r.id))) {
        row.published_at = new Date();
        row.attempts++;
      }
      return ids.length;
    }
    if (query.includes('last_error = $2')) {
      const row = this.rows.find((r) => r.id === values[0])!;
      row.attempts++;
      row.last_error = String(values[1]);
      return 1;
    }
    if (query.includes('DELETE FROM outbox_events')) return 0;
    throw new Error(`unexpected SQL: ${query}`);
  }
}

class FakeSink implements EventSink {
  sent: DomainEvent[] = [];
  failOn: string | null = null;

  async publish(event: DomainEvent): Promise<void> {
    if (event.type === this.failOn) throw new Error('broker unavailable');
    this.sent.push(event);
  }
}

const payment = () => ({ paymentId: randomUUID(), bookingId: randomUUID(), amount: 80, currency: 'MAD' });

describe('transactional outbox', () => {
  it('writes the event through the transaction it is given, with its envelope', async () => {
    const db = new FakeOutboxDb();
    const tx = new FakeOutboxDb();
    const publisher = new OutboxEventPublisher(db, 'payment');
    const data = payment();

    await runWithContext({ requestId: 'req-42' }, () => publisher.publish('PaymentSucceeded', data, tx));

    expect(db.rows).toHaveLength(0);
    expect(tx.rows).toHaveLength(1);
    const row = tx.rows[0]!;
    expect(row).toMatchObject({ type: 'PaymentSucceeded', source: 'payment', correlation_id: 'req-42' });
    expect(JSON.parse(row.payload)).toEqual(data);
    expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(row.occurred_at)).not.toBeNaN();
  });

  it('uses its own client outside a transaction and tells the relay something is waiting', async () => {
    const db = new FakeOutboxDb();
    const publisher = new OutboxEventPublisher(db, 'payment');
    publisher.onRecorded = vi.fn();
    await publisher.publish('PaymentFailed', {
      paymentId: randomUUID(),
      bookingId: randomUUID(),
      reason: null,
    });
    expect(db.rows).toHaveLength(1);
    expect(publisher.onRecorded).toHaveBeenCalledOnce();
  });

  it('relays committed events in order and marks them published', async () => {
    const db = new FakeOutboxDb();
    const sink = new FakeSink();
    const publisher = new OutboxEventPublisher(db, 'booking');
    await publisher.publish('PaymentSucceeded', payment());
    await publisher.publish('RefundFailed', {
      paymentId: randomUUID(),
      bookingId: randomUUID(),
      amount: 10,
      idempotencyKey: 'k',
      reason: 'x',
    });
    await publisher.publish('PaymentFailed', {
      paymentId: randomUUID(),
      bookingId: randomUUID(),
      reason: 'card',
    });

    const relay = new OutboxRelay({ db, sink, logger, batchSize: 2 });
    expect(await relay.drain()).toBe(3);

    expect(sink.sent.map((event) => event.type)).toEqual([
      'PaymentSucceeded',
      'RefundFailed',
      'PaymentFailed',
    ]);
    expect(sink.sent[0]!.data).toEqual(JSON.parse(db.rows[0]!.payload));
    expect(db.rows.every((row) => row.published_at)).toBe(true);
    expect(await relay.drain()).toBe(0);
  });

  it('keeps what the broker refused for later, without losing what already went out', async () => {
    const db = new FakeOutboxDb();
    const sink = new FakeSink();
    const publisher = new OutboxEventPublisher(db, 'booking');
    await publisher.publish('PaymentSucceeded', payment());
    await publisher.publish('PaymentFailed', {
      paymentId: randomUUID(),
      bookingId: randomUUID(),
      reason: 'card',
    });
    await publisher.publish('PaymentSucceeded', payment());
    sink.failOn = 'PaymentFailed';

    const relay = new OutboxRelay({ db, sink, logger });
    await expect(relay.drain()).rejects.toThrow('broker unavailable');
    expect(sink.sent).toHaveLength(1);
    expect(db.rows.map((row) => Boolean(row.published_at))).toEqual([true, false, false]);
    expect(db.rows[1]).toMatchObject({ attempts: 1, last_error: 'Error: broker unavailable' });

    // the broker is back: the rest goes out, still in order
    sink.failOn = null;
    expect(await relay.drain()).toBe(2);
    expect(sink.sent.map((event) => event.type)).toEqual([
      'PaymentSucceeded',
      'PaymentFailed',
      'PaymentSucceeded',
    ]);
  });
});

describe('dispatching an event', () => {
  it('runs the handler under the request id that caused the event', async () => {
    const seen: (string | undefined)[] = [];
    const event = { ...testEvent('PaymentSucceeded', payment()), correlationId: 'req-7' };
    const handled = await dispatchEvent(
      {
        PaymentSucceeded: async () => {
          seen.push(currentRequestId());
        },
      },
      event,
      logger,
    );
    expect(handled).toBe(true);
    expect(seen).toEqual(['req-7']);
  });

  it('ignores types the service does not handle', async () => {
    expect(await dispatchEvent({}, testEvent('PaymentSucceeded', payment()), logger)).toBe(false);
  });

  it('lets a handler failure through, so the consumer can retry the message', async () => {
    const failing = {
      PaymentSucceeded: async () => {
        throw new Error('database down');
      },
    };
    await expect(dispatchEvent(failing, testEvent('PaymentSucceeded', payment()))).rejects.toThrow(
      'database down',
    );
  });
});
