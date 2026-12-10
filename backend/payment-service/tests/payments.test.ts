import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  badRequest,
  createAuthMiddleware,
  createTestTokens,
  createTokenVerifier,
  dispatchEvent,
  RecordingEventPublisher,
  testEvent,
  type ServiceClient,
} from '@mirona/shared';
import { createApp } from '../src/app';
import { createEventHandlers } from '../src/application/consumers';
import type { PaymentDeps } from '../src/application/payments';
import { loadEnv } from '../src/config/env';
import { createDeps } from '../src/container';
import type { GatewayEvent, GatewayStatus, PaymentGateway } from '../src/infrastructure/gateway';

class FakeGateway implements PaymentGateway {
  created = 0;
  refunds: { gatewayId: string; amount: number }[] = [];
  // the next refund call fails with it (an outage, or the gateway refusing)
  refundError: Error | null = null;
  async createIntent() {
    this.created++;
    return {
      gatewayId: `pi_${randomUUID()}`,
      clientSecret: 'secret_test',
      status: 'pending' as GatewayStatus,
    };
  }
  async retrieve() {
    return { status: 'pending' as GatewayStatus, clientSecret: 'secret_test' };
  }
  async refund(input: { gatewayId: string; amount: number }) {
    const error = this.refundError;
    this.refundError = null;
    if (error) throw error;
    this.refunds.push(input);
    return { refundId: `re_${randomUUID()}` };
  }
  // the test signs events with the word "valid"
  parseWebhook(raw: Buffer, signature: string | undefined): GatewayEvent {
    if (signature !== 'valid') throw badRequest('Invalid webhook signature', 'INVALID_SIGNATURE');
    return JSON.parse(raw.toString()) as GatewayEvent;
  }
}

const payeeId = randomUUID();
const payeeOwner = randomUUID();
const profiles: ServiceClient = {
  get: async <T>() => ({ ownerUserId: payeeOwner }) as T,
  post: async () => undefined as never,
  patch: async () => undefined as never,
  delete: async () => undefined as never,
};

let deps: PaymentDeps;
let api: ReturnType<typeof request>;
let tokens: Awaited<ReturnType<typeof createTestTokens>>;
const gateway = new FakeGateway();
const events = new RecordingEventPublisher();
const internal = { 'x-internal-token': 'test-internal-token-0123456789abcdef' };
const bearer = async (userId: string, roles: ('admin' | 'client' | 'salon')[]) => ({
  Authorization: `Bearer ${await tokens.sign(userId, roles)}`,
});

beforeAll(async () => {
  tokens = await createTestTokens();
  deps = createDeps(loadEnv(), { gateway, events, profiles });
  api = request(
    createApp(
      deps,
      createAuthMiddleware(
        createTokenVerifier({ jwks: tokens.jwks, issuer: tokens.issuer, audience: tokens.audience }),
      ),
    ),
  );
});
beforeEach(async () => {
  await deps.db.$executeRawUnsafe('TRUNCATE transactions, payouts, webhook_events, payment_intents CASCADE');
  events.clear();
  gateway.created = 0;
  gateway.refunds.length = 0;
  gateway.refundError = null;
});
afterAll(() => deps.db.$disconnect());

const userId = randomUUID();
const createIntent = (overrides: object = {}) =>
  api
    .post('/internal/payments/intents')
    .set(internal)
    .send({
      bookingId: randomUUID(),
      userId,
      payeeId,
      amount: 80.5,
      currency: 'mad',
      idempotencyKey: `booking-${randomUUID()}`,
      ...overrides,
    });

const webhook = (event: Partial<GatewayEvent>, signature = 'valid') =>
  api
    .post('/payments/webhook')
    .set('stripe-signature', signature)
    .set('content-type', 'application/json')
    .send(
      JSON.stringify({
        id: `evt_${randomUUID()}`,
        type: 'payment_intent.succeeded',
        failureReason: null,
        amountRefunded: null,
        ...event,
      }),
    );

// the booking saga's command, as the RabbitMQ consumer receives it
const requestRefund = (paymentId: string, amount: number, idempotencyKey = `r-${randomUUID()}`) =>
  dispatchEvent(
    createEventHandlers(deps),
    testEvent('RefundRequested', {
      paymentId,
      bookingId: randomUUID(),
      amount,
      currency: 'MAD',
      idempotencyKey,
      reason: 'cancellation',
    }),
  );

async function paidIntent() {
  const intent = (await createIntent().expect(201)).body.data;
  const stored = await deps.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
  await webhook({ kind: 'payment_succeeded', gatewayId: stored.gatewayId }).expect(200);
  return { intent, gatewayId: stored.gatewayId! };
}

describe('payment intents', () => {
  it('creates one intent per idempotency key (spec 8.7)', async () => {
    const key = `booking-${randomUUID()}`;
    const bookingId = randomUUID();
    const first = await createIntent({ idempotencyKey: key, bookingId }).expect(201);
    expect(first.body.data).toMatchObject({
      amount: 80.5,
      currency: 'MAD',
      status: 'pending',
      clientSecret: 'secret_test',
    });

    const again = await createIntent({ idempotencyKey: key, bookingId }).expect(201);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(gateway.created).toBe(1);

    const misuse = await createIntent({ idempotencyKey: key });
    expect(misuse.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('is only reachable by other services', async () => {
    const res = await api.post('/internal/payments/intents').send({});
    expect(res.status).toBe(403);
  });
});

describe('webhooks', () => {
  it('confirms the payment once and tells booking-service (spec 8.8)', async () => {
    const intent = (await createIntent().expect(201)).body.data;
    const stored = await deps.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    const id = `evt_${randomUUID()}`;
    await webhook({ id, kind: 'payment_succeeded', gatewayId: stored.gatewayId }).expect(200);
    const duplicate = await webhook({ id, kind: 'payment_succeeded', gatewayId: stored.gatewayId }).expect(
      200,
    );

    expect(duplicate.body.duplicate).toBe(true);
    expect(events.ofType('PaymentSucceeded')).toEqual([
      { paymentId: intent.id, bookingId: intent.bookingId, amount: 80.5, currency: 'MAD' },
    ]);
    expect((await deps.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } })).status).toBe(
      'succeeded',
    );
  });

  it('logs an event it cannot match and answers 500 so the gateway retries (spec 8.8)', async () => {
    const res = await webhook({ kind: 'payment_succeeded', gatewayId: 'pi_unknown' });
    expect(res.status).toBe(500);
    const stored = await deps.db.webhookEvent.findFirstOrThrow();
    expect(stored).toMatchObject({ processedAt: null, lastError: 'unknown payment' });
  });

  it('rejects unsigned webhooks and records failures', async () => {
    expect((await webhook({ kind: 'payment_succeeded' }, 'forged')).status).toBe(400);

    const intent = (await createIntent().expect(201)).body.data;
    const stored = await deps.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    await webhook({
      kind: 'payment_failed',
      gatewayId: stored.gatewayId,
      failureReason: 'card declined',
    }).expect(200);
    expect(events.ofType('PaymentFailed')).toEqual([
      { paymentId: intent.id, bookingId: intent.bookingId, reason: 'card declined' },
    ]);
  });
});

describe('refunds and the ledger', () => {
  it('refunds what the booking saga asks, partially then fully, never more than was paid', async () => {
    const { intent } = await paidIntent();
    await requestRefund(intent.id, 30);
    expect(events.ofType('RefundProcessed')).toEqual([
      expect.objectContaining({ amount: 30, totalRefunded: 30, reason: 'cancellation' }),
    ]);

    // more than what is left: reported back to the saga, never retried
    await requestRefund(intent.id, 60);
    expect(events.ofType('RefundFailed')).toEqual([
      expect.objectContaining({
        paymentId: intent.id,
        amount: 60,
        reason: expect.stringMatching(/INVALID_REFUND_AMOUNT/),
      }),
    ]);

    await requestRefund(intent.id, 50.5);
    const payment = await deps.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    expect(payment).toMatchObject({ status: 'refunded', amountRefunded: 8050 });
    expect(gateway.refunds.map((r) => r.amount)).toEqual([3000, 5050]);
    expect(events.ofType('RefundProcessed').map((e) => e.totalRefunded)).toEqual([30, 80.5]);
  });

  it('refunds once per idempotency key, however often the command is delivered', async () => {
    const { intent } = await paidIntent();
    const key = `cancel-${randomUUID()}`;
    await requestRefund(intent.id, 20, key);
    await requestRefund(intent.id, 20, key);
    expect(gateway.refunds).toHaveLength(1);
    expect(events.ofType('RefundProcessed')).toHaveLength(1);
    expect(await deps.db.transaction.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it('leaves a refund to the broker to retry when the gateway is down, and records nothing', async () => {
    const { intent } = await paidIntent();
    gateway.refundError = new Error('connect ETIMEDOUT');
    await expect(requestRefund(intent.id, 20, 'cancel-retry-me')).rejects.toThrow(/ETIMEDOUT/);
    expect(events.ofType('RefundFailed')).toHaveLength(0);
    expect((await deps.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } })).amountRefunded).toBe(
      0,
    );

    // the redelivery goes through
    await requestRefund(intent.id, 20, 'cancel-retry-me');
    expect(gateway.refunds).toHaveLength(1);
  });

  it('lets an admin refund, once per Idempotency-Key header', async () => {
    const { intent } = await paidIntent();
    const admin = { ...(await bearer(randomUUID(), ['admin'])), 'idempotency-key': 'k-12345678' };
    const first = await api.post(`/payments/${intent.id}/refund`).set(admin).send({ amount: 10 }).expect(200);
    expect(first.body.data).toMatchObject({ amountRefunded: 10 });
    await api.post(`/payments/${intent.id}/refund`).set(admin).send({ amount: 10 }).expect(200);
    expect(gateway.refunds).toHaveLength(1);
    expect(events.ofType('RefundProcessed')).toEqual([expect.objectContaining({ reason: 'admin' })]);
  });

  it('keeps an append-only ledger (spec 8.9)', async () => {
    await paidIntent();
    const ledger = await deps.db.transaction.findMany({ orderBy: { eventTs: 'asc' } });
    expect(ledger.map((t) => t.status)).toEqual(['created', 'succeeded']);
    await expect(
      deps.db.transaction.update({ where: { id: ledger[0]!.id }, data: { amount: 1 } }),
    ).rejects.toThrow(/append-only/);
  });
});

describe('payouts and reports', () => {
  it('computes payouts per payee with the commission, idempotently', async () => {
    const { intent } = await paidIntent();
    await paidIntent();
    await requestRefund(intent.id, 20.5);

    const admin = await bearer(randomUUID(), ['admin']);
    const period = {
      periodStart: new Date(Date.now() - 86_400_000).toISOString(),
      periodEnd: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const first = await api.post('/payments/payouts/run').set(admin).send(period).expect(200);
    // 80.5 + 80.5 - 20.5 = 140.5, minus 10 %
    expect(first.body.data).toEqual([
      expect.objectContaining({
        payeeId,
        grossAmount: 140.5,
        feeAmount: 14.05,
        netAmount: 126.45,
        paymentCount: 2,
      }),
    ]);
    await api.post('/payments/payouts/run').set(admin).send(period).expect(200);
    expect(await deps.db.payout.count()).toBe(1);

    // once paid, a payout keeps its amounts even if a refund comes later
    await api
      .patch(`/payments/payouts/${first.body.data[0].id}`)
      .set(admin)
      .send({ status: 'paid' })
      .expect(200);
    await requestRefund(intent.id, 10);
    const again = await api.post('/payments/payouts/run').set(admin).send(period).expect(200);
    expect(again.body.data[0]).toMatchObject({ status: 'paid', grossAmount: 140.5, netAmount: 126.45 });

    expect(
      (await api.get(`/payments/payouts?payeeId=${payeeId}`).set(await bearer(payeeOwner, ['salon']))).body
        .data,
    ).toHaveLength(1);
    expect(
      (await api.get(`/payments/payouts?payeeId=${payeeId}`).set(await bearer(randomUUID(), ['salon'])))
        .status,
    ).toBe(403);

    const report = await api
      .get(`/payments/reports/reconciliation?from=${period.periodStart}&to=${period.periodEnd}`)
      .set(admin)
      .expect(200);
    // both refunds are in the ledger: 20.5 + 10
    expect(report.body.data.lines).toContainEqual({
      currency: 'MAD',
      kind: 'refund',
      status: 'succeeded',
      count: 2,
      amount: 30.5,
    });
  });

  it('shows a payment to its payer and admins only', async () => {
    const { intent } = await paidIntent();
    expect((await api.get(`/payments/${intent.id}`).set(await bearer(userId, ['client']))).status).toBe(200);
    expect((await api.get(`/payments/${intent.id}`).set(await bearer(randomUUID(), ['client']))).status).toBe(
      404,
    );
  });
});
