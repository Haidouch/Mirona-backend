import type { ApiDocsOptions } from '@mirona/shared';

// One summary per route; parameters, bodies, security and roles come from the routes themselves.
export const apiDocs: ApiDocsOptions = {
  title: 'Mirona · payment-service',
  description:
    'Payments (spec 8): Stripe payment intents and webhooks, refunds, an append-only ledger, payouts and ' +
    'reconciliation. Amounts are in normal units (80.5 MAD).',
  routes: {
    'POST /payments/webhook': {
      summary: 'Stripe webhook',
      description:
        'Called by Stripe with the raw event; verified with the `Stripe-Signature` header, no user token.',
      headers: [{ name: 'Stripe-Signature', required: true }],
    },
    'GET /payments/:id': 'One payment (its payer or an admin)',
    'POST /payments/:id/refund': {
      summary: 'Refund a payment, fully or partly',
      headers: [{ name: 'Idempotency-Key', description: 'Optional: the same key never refunds twice' }],
    },
    'GET /payments/payouts': 'Payouts of a salon or barber (its owner) or all of them (admin)',
    'POST /payments/payouts/run': 'Compute the payouts of a period, minus the platform commission',
    'PATCH /payments/payouts/:id': 'Mark a payout paid or failed',
    'GET /payments/reports/reconciliation': 'Ledger totals of a period, by currency, kind and status',
    'POST /internal/payments/intents':
      'Create (or return, same idempotency key) the payment intent of a booking',
    'POST /internal/payments/:id/sync': 'Ask Stripe for the current status of a payment',
    'GET /internal/payments': 'Payments of a booking (`?bookingId=`)',
  },
};
