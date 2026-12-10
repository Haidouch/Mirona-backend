import {
  AppError,
  badRequest,
  forbidden,
  hasRole,
  notFound,
  type AuthUser,
  type EventPublisher,
  type Logger,
  type RefundReason,
  type ServiceClient,
} from '@mirona/shared';
import type { PaymentEnv } from '../config/env';
import type { PaymentIntent, PaymentStatus, Prisma, PrismaClient } from '../db';
import type { GatewayEvent, PaymentGateway } from '../infrastructure/gateway';

export interface PaymentDeps {
  db: PrismaClient;
  env: PaymentEnv;
  logger: Logger;
  events: EventPublisher;
  gateway: PaymentGateway;
  // profile-service: who owns a payee profile (payout reports)
  profiles: ServiceClient;
}

// 80.5 MAD -> 8050 centimes
export const toMinor = (amount: number) => Math.round(amount * 100);
export const toMajor = (minor: number) => minor / 100;

export function toPaymentView(intent: PaymentIntent) {
  return {
    id: intent.id,
    bookingId: intent.bookingId,
    userId: intent.userId,
    payeeId: intent.payeeId,
    amount: toMajor(intent.amount),
    currency: intent.currency,
    method: intent.method,
    status: intent.status,
    amountRefunded: toMajor(intent.amountRefunded),
    failureReason: intent.failureReason,
    createdAt: intent.createdAt,
    updatedAt: intent.updatedAt,
  };
}

type Tx = Prisma.TransactionClient;

// the append-only ledger
async function record(
  db: Tx,
  intent: PaymentIntent,
  kind: 'payment' | 'refund',
  status: string,
  amount: number,
  gatewayTxId: string | null,
  idempotencyKey: string | null = null,
) {
  await db.transaction.create({
    data: {
      intentId: intent.id,
      kind,
      status,
      amount,
      currency: intent.currency,
      gatewayTxId,
      idempotencyKey,
    },
  });
}

// Serializes the changes to one payment (a refund and the gateway's webhook about it, two refunds at once).
async function lockIntent(tx: Tx, id: string): Promise<PaymentIntent | null> {
  await tx.$queryRaw`SELECT id FROM payment_intents WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.paymentIntent.findUnique({ where: { id } });
}

// a refund waits for the gateway while it holds the payment's row
const REFUND_TX = { timeout: 45_000 };

export interface CreateIntentInput {
  bookingId: string;
  userId: string;
  payeeId: string;
  amount: number;
  currency: string;
  method: string;
  idempotencyKey: string;
}

// Called by booking-service. The same idempotency key always returns the same intent (spec 8.7).
export async function createIntent(deps: PaymentDeps, input: CreateIntentInput) {
  const existing = await deps.db.paymentIntent.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    if (existing.bookingId !== input.bookingId || existing.amount !== toMinor(input.amount)) {
      throw badRequest('This idempotency key was used for another payment', 'IDEMPOTENCY_KEY_REUSED');
    }
    const live = existing.gatewayId ? await deps.gateway.retrieve(existing.gatewayId) : null;
    return { ...toPaymentView(existing), clientSecret: live?.clientSecret ?? null };
  }
  if (input.method !== 'card')
    throw badRequest('Only card payments are supported online', 'UNSUPPORTED_METHOD');

  const amount = toMinor(input.amount);
  const intent = await deps.db.paymentIntent.create({
    data: { ...input, amount, currency: input.currency.toUpperCase() },
  });
  try {
    const gateway = await deps.gateway.createIntent({
      amount,
      currency: intent.currency,
      idempotencyKey: input.idempotencyKey,
      metadata: { paymentId: intent.id, bookingId: input.bookingId },
    });
    const updated = await deps.db.paymentIntent.update({
      where: { id: intent.id },
      data: { gatewayId: gateway.gatewayId },
    });
    await record(deps.db, updated, 'payment', 'created', amount, gateway.gatewayId);
    return { ...toPaymentView(updated), clientSecret: gateway.clientSecret };
  } catch (error) {
    await deps.db.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'failed', failureReason: 'gateway error' },
    });
    throw error;
  }
}

export async function getPayment(deps: PaymentDeps, user: AuthUser, id: string) {
  const intent = await deps.db.paymentIntent.findUnique({ where: { id } });
  if (!intent) throw notFound('Payment');
  if (intent.userId !== user.id && !hasRole(user, 'admin')) throw notFound('Payment');
  return toPaymentView(intent);
}

export async function listForBooking(deps: PaymentDeps, bookingId: string) {
  const intents = await deps.db.paymentIntent.findMany({
    where: { bookingId },
    orderBy: { createdAt: 'desc' },
  });
  return intents.map(toPaymentView);
}

// booking-service's safety net when an event was lost: ask the gateway for the real status
export async function syncStatus(deps: PaymentDeps, id: string) {
  const intent = await deps.db.paymentIntent.findUnique({ where: { id } });
  if (!intent) throw notFound('Payment');
  if (intent.status === 'pending' && intent.gatewayId) {
    const live = await deps.gateway.retrieve(intent.gatewayId);
    if (live.status !== 'pending') {
      await applyGatewayEvent(deps, {
        id: `sync-${intent.id}-${live.status}`,
        type: 'sync',
        kind:
          live.status === 'succeeded'
            ? 'payment_succeeded'
            : live.status === 'canceled'
              ? 'payment_canceled'
              : 'payment_failed',
        gatewayId: intent.gatewayId,
        failureReason: null,
        amountRefunded: null,
      });
    }
  }
  return toPaymentView(await deps.db.paymentIntent.findUniqueOrThrow({ where: { id } }));
}

const REFUNDABLE: PaymentStatus[] = ['succeeded', 'partially_refunded'];

// Full or partial refund: asked by the booking saga (RefundRequested) or by an admin. The same idempotency key
// refunds once, however many times it is asked: the gateway gets the key too, and the ledger keeps it.
export async function refund(
  deps: PaymentDeps,
  id: string,
  input: { amount?: number; idempotencyKey: string; reason: RefundReason },
) {
  return deps.db.$transaction(async (tx) => {
    const intent = await lockIntent(tx, id);
    if (!intent) throw notFound('Payment');
    const done = await tx.transaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (done) {
      if (done.intentId !== id) {
        throw badRequest('This idempotency key was used for another payment', 'IDEMPOTENCY_KEY_REUSED');
      }
      return toPaymentView(intent);
    }
    if (!REFUNDABLE.includes(intent.status) || !intent.gatewayId) {
      throw new AppError(409, 'NOT_REFUNDABLE', 'Only a completed payment can be refunded');
    }
    const remaining = intent.amount - intent.amountRefunded;
    const amount = input.amount === undefined ? remaining : toMinor(input.amount);
    if (amount <= 0 || amount > remaining) {
      throw badRequest(
        `The refund must be between 0 and ${toMajor(remaining)} ${intent.currency}`,
        'INVALID_REFUND_AMOUNT',
      );
    }
    const { refundId } = await deps.gateway.refund({
      gatewayId: intent.gatewayId,
      amount,
      idempotencyKey: input.idempotencyKey,
    });
    const refunded = intent.amountRefunded + amount;
    const updated = await tx.paymentIntent.update({
      where: { id },
      data: {
        amountRefunded: refunded,
        status: refunded >= intent.amount ? 'refunded' : 'partially_refunded',
      },
    });
    await record(tx, updated, 'refund', 'succeeded', amount, refundId, input.idempotencyKey);
    await deps.events.publish(
      'RefundProcessed',
      {
        paymentId: id,
        bookingId: intent.bookingId,
        amount: toMajor(amount),
        totalRefunded: toMajor(refunded),
        currency: intent.currency,
        reason: input.reason,
      },
      tx,
    );
    return toPaymentView(updated);
  }, REFUND_TX);
}

// --- webhooks ---

// Applies a gateway event to our payment. Returns false when the payment isn't known (yet).
async function applyGatewayEvent(deps: PaymentDeps, event: GatewayEvent): Promise<boolean> {
  if (event.kind === 'other' || !event.gatewayId) return true;
  const known = await deps.db.paymentIntent.findUnique({
    where: { gatewayId: event.gatewayId },
    select: { id: true },
  });
  if (!known) return false;
  // the change and its event are written together (transactional outbox)
  await deps.db.$transaction((tx) => applyToIntent(deps, tx, known.id, event));
  return true;
}

async function applyToIntent(deps: PaymentDeps, tx: Tx, id: string, event: GatewayEvent) {
  const intent = (await lockIntent(tx, id))!;
  if (event.kind === 'payment_succeeded' && intent.status === 'pending') {
    const updated = await tx.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'succeeded' },
    });
    await record(tx, updated, 'payment', 'succeeded', intent.amount, event.id);
    await deps.events.publish(
      'PaymentSucceeded',
      {
        paymentId: intent.id,
        bookingId: intent.bookingId,
        amount: toMajor(intent.amount),
        currency: intent.currency,
      },
      tx,
    );
  } else if (
    (event.kind === 'payment_failed' || event.kind === 'payment_canceled') &&
    intent.status === 'pending'
  ) {
    const status = event.kind === 'payment_failed' ? 'failed' : 'canceled';
    const updated = await tx.paymentIntent.update({
      where: { id: intent.id },
      data: { status, failureReason: event.failureReason },
    });
    await record(tx, updated, 'payment', status, intent.amount, event.id);
    await deps.events.publish(
      'PaymentFailed',
      { paymentId: intent.id, bookingId: intent.bookingId, reason: event.failureReason },
      tx,
    );
  } else if (
    event.kind === 'refunded' &&
    event.amountRefunded !== null &&
    event.amountRefunded > intent.amountRefunded
  ) {
    // a refund made from the gateway's dashboard rather than through us (ours are already counted: the row
    // lock makes this webhook wait for the refund that caused it)
    const amount = event.amountRefunded - intent.amountRefunded;
    const updated = await tx.paymentIntent.update({
      where: { id: intent.id },
      data: {
        amountRefunded: event.amountRefunded,
        status: event.amountRefunded >= intent.amount ? 'refunded' : 'partially_refunded',
      },
    });
    await record(tx, updated, 'refund', 'succeeded', amount, event.id);
    await deps.events.publish(
      'RefundProcessed',
      {
        paymentId: intent.id,
        bookingId: intent.bookingId,
        amount: toMajor(amount),
        totalRefunded: toMajor(event.amountRefunded),
        currency: intent.currency,
        reason: 'gateway',
      },
      tx,
    );
  }
}

// Each event is processed once. One we can't match yet is answered 500 so the gateway retries it (spec 8.8).
export async function handleWebhook(deps: PaymentDeps, rawBody: Buffer, signature: string | undefined) {
  const event = deps.gateway.parseWebhook(rawBody, signature);
  const stored = await deps.db.webhookEvent.upsert({
    where: { id: event.id },
    create: { id: event.id, type: event.type, attempts: 1 },
    update: { attempts: { increment: 1 } },
  });
  if (stored.processedAt) return { duplicate: true };

  try {
    const matched = await applyGatewayEvent(deps, event);
    if (!matched) {
      await deps.db.webhookEvent.update({ where: { id: event.id }, data: { lastError: 'unknown payment' } });
      deps.logger.warn(
        { eventId: event.id, type: event.type, gatewayId: event.gatewayId },
        'webhook for an unknown payment, the gateway will retry',
      );
      throw new AppError(500, 'UNKNOWN_PAYMENT', 'Payment not found yet');
    }
    if (event.kind === 'other')
      deps.logger.info({ eventId: event.id, type: event.type }, 'webhook type not handled, recorded');
    await deps.db.webhookEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date(), lastError: null },
    });
    return { duplicate: false };
  } catch (error) {
    if (!(error instanceof AppError)) {
      await deps.db.webhookEvent.update({
        where: { id: event.id },
        data: { lastError: String(error).slice(0, 500) },
      });
    }
    throw error;
  }
}

export async function assertOwnsPayee(deps: PaymentDeps, user: AuthUser, payeeId: string) {
  if (hasRole(user, 'admin')) return;
  const profile = await deps.profiles.get<{ ownerUserId: string }>(`/internal/profiles/${payeeId}`);
  if (profile.ownerUserId !== user.id) throw forbidden();
}
