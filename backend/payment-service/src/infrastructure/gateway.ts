import Stripe from 'stripe';
import { AppError, badRequest } from '@mirona/shared';

export type GatewayStatus = 'pending' | 'succeeded' | 'failed' | 'canceled';

export interface GatewayIntent {
  gatewayId: string;
  clientSecret: string | null;
  status: GatewayStatus;
}

// the few webhook facts the service acts on, independent of the provider's event format
export interface GatewayEvent {
  id: string;
  type: string;
  kind: 'payment_succeeded' | 'payment_failed' | 'payment_canceled' | 'refunded' | 'other';
  gatewayId: string | null;
  failureReason: string | null;
  // total refunded so far, minor units
  amountRefunded: number | null;
}

export interface PaymentGateway {
  createIntent(input: {
    amount: number;
    currency: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<GatewayIntent>;
  retrieve(gatewayId: string): Promise<{ status: GatewayStatus; clientSecret: string | null }>;
  refund(input: { gatewayId: string; amount: number; idempotencyKey: string }): Promise<{ refundId: string }>;
  parseWebhook(rawBody: Buffer, signature: string | undefined): GatewayEvent;
}

const statusOf = (status: Stripe.PaymentIntent.Status): GatewayStatus => {
  if (status === 'succeeded') return 'succeeded';
  if (status === 'canceled') return 'canceled';
  return 'pending';
};

export class StripeGateway implements PaymentGateway {
  private readonly stripe: Stripe;

  constructor(
    secretKey: string,
    private readonly webhookSecret: string | undefined,
  ) {
    this.stripe = new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 10_000 });
  }

  async createIntent(input: {
    amount: number;
    currency: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }) {
    const intent = await this.stripe.paymentIntents.create(
      {
        amount: input.amount,
        currency: input.currency.toLowerCase(),
        // cards and the wallets enabled on the Stripe account (Apple Pay, Google Pay...)
        automatic_payment_methods: { enabled: true },
        metadata: input.metadata,
      },
      { idempotencyKey: input.idempotencyKey },
    );
    return { gatewayId: intent.id, clientSecret: intent.client_secret, status: statusOf(intent.status) };
  }

  async retrieve(gatewayId: string) {
    const intent = await this.stripe.paymentIntents.retrieve(gatewayId);
    return { status: statusOf(intent.status), clientSecret: intent.client_secret };
  }

  async refund(input: { gatewayId: string; amount: number; idempotencyKey: string }) {
    try {
      const refund = await this.stripe.refunds.create(
        { payment_intent: input.gatewayId, amount: input.amount },
        { idempotencyKey: input.idempotencyKey },
      );
      return { refundId: refund.id };
    } catch (error) {
      // Stripe refused it (already refunded, disputed, ...): asking again won't help. Network and server errors
      // stay as they are, to be retried.
      const type = (error as { type?: string }).type;
      if (type === 'StripeInvalidRequestError' || type === 'StripeCardError') {
        throw new AppError(422, 'REFUND_DECLINED', (error as Error).message);
      }
      throw error;
    }
  }

  parseWebhook(rawBody: Buffer, signature: string | undefined): GatewayEvent {
    if (!this.webhookSecret)
      throw new AppError(503, 'WEBHOOK_NOT_CONFIGURED', 'Webhook secret is not configured');
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature ?? '', this.webhookSecret);
    } catch {
      throw badRequest('Invalid webhook signature', 'INVALID_SIGNATURE');
    }
    const object = event.data.object as {
      id?: string;
      object?: string;
      payment_intent?: string | null;
      amount_refunded?: number;
      last_payment_error?: { message?: string } | null;
    };
    const base = { id: event.id, type: event.type, failureReason: null, amountRefunded: null };
    switch (event.type) {
      case 'payment_intent.succeeded':
        return { ...base, kind: 'payment_succeeded', gatewayId: object.id ?? null };
      case 'payment_intent.payment_failed':
        return {
          ...base,
          kind: 'payment_failed',
          gatewayId: object.id ?? null,
          failureReason: object.last_payment_error?.message ?? null,
        };
      case 'payment_intent.canceled':
        return { ...base, kind: 'payment_canceled', gatewayId: object.id ?? null };
      case 'charge.refunded':
        return {
          ...base,
          kind: 'refunded',
          gatewayId: object.payment_intent ?? null,
          amountRefunded: object.amount_refunded ?? null,
        };
      default:
        return { ...base, kind: 'other', gatewayId: null };
    }
  }
}

export class UnconfiguredGateway implements PaymentGateway {
  private unavailable(): never {
    throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payment is not configured');
  }
  createIntent(): Promise<GatewayIntent> {
    return this.unavailable();
  }
  retrieve(): Promise<{ status: GatewayStatus; clientSecret: string | null }> {
    return this.unavailable();
  }
  refund(): Promise<{ refundId: string }> {
    return this.unavailable();
  }
  parseWebhook(): GatewayEvent {
    return this.unavailable();
  }
}
