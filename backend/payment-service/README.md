# payment-service

Money (spec 8): online payments with Stripe, refunds, an append-only ledger of everything that happened,
payouts to salons and independent barbers minus the platform commission, and reconciliation reports.
Card data never reaches Mirona: the app confirms the payment with Stripe directly, using the `clientSecret`.

**Port** 5006 · **Database** `payment_db` · **Also uses** Stripe (test mode in development)

## What it does

- **Payment intents** for bookings, created by booking-service. The same idempotency key always returns the
  same intent (spec 8.7), and the key is also sent to Stripe, so a retry can never charge twice.
- **Statuses** follow Stripe: `pending`, `succeeded`, `failed`, `canceled`, `partially_refunded`, `refunded`.
- **Webhooks** (`payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`,
  `charge.refunded`): the signature is verified, each event is processed once, and the result is published to
  booking-service. An event for a payment not known yet answers 500 so that Stripe tries again later
  (spec 8.8). Refunds made from the Stripe dashboard are picked up too.
- **Refunds,** full or partial: asked by booking-service with a `RefundRequested` command when a booking is
  cancelled (the amount comes from the refund policy), or by an admin. Never more than what is left to refund.
  Each refund has an idempotency key, sent to Stripe and kept unique in the ledger, so a command delivered twice
  refunds once. Refunds of one payment are serialized (row lock), and so is the Stripe webhook that follows.
  The answer goes back as `RefundProcessed`; a refund Stripe refuses is answered `RefundFailed`; an outage is
  retried through RabbitMQ.
- **Status check:** booking-service can ask for the real status at Stripe, its safety net if an event is lost.
- **Ledger:** every payment and refund is a row in `transactions`; a database trigger forbids updating or
  deleting rows, so the history can't be rewritten.
- **Payouts** (spec 8.3): for a period, per payee and currency: what was paid minus what was refunded (gross),
  minus the platform commission (`PLATFORM_FEE_PERCENT`, 10 % by default), scheduled `PAYOUT_DELAY_DAYS` after
  the end of the period. Running the same period again updates the scheduled payouts instead of creating new
  ones; a payout already marked `paid` is never changed. The transfer itself is done outside the platform for
  now: an admin marks the payout `paid` or `failed`.
- **Reconciliation** (spec 8.3): for a period, the ledger totals by currency, kind and status, to compare with
  Stripe's reports.

Amounts are stored in minor units (centimes) as integers, so there are no rounding errors; the API speaks in
normal units (`80.5` MAD).

## Folder structure

```
src/
├── infrastructure/gateway.ts PaymentGateway (the port), StripeGateway, and UnconfiguredGateway (answers
│                             503 PAYMENTS_UNAVAILABLE when Stripe keys are missing)
├── application/
│   ├── payments.ts           intents, refunds, status check, webhook handling, who may see what
│   ├── consumers.ts          RefundRequested (the booking saga's command)
│   └── reports.ts            payouts and reconciliation
├── presentation/routes.ts    the webhook (raw body, mounted before the JSON parser), public, admin and
│                             internal routes, Zod schemas
└── config/env.ts, container.ts, app.ts, server.ts, db.ts
tests/payments.test.ts        with a fake gateway: idempotency, webhooks, refunds, payouts, reconciliation
```

## Data (`prisma/schema.prisma`)

| Table             | Holds                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment_intents` | booking, payer, payee, amount and currency, status, Stripe id, idempotency key (unique), amount refunded                                                    |
| `transactions`    | the ledger: kind (`payment`, `refund`), status, amount, Stripe transaction id, refund idempotency key (unique), date; **append-only**                       |
| `webhook_events`  | Stripe event ids already processed                                                                                                                          |
| `outbox_events`   | events to publish, written with the change; deleted 3 days after publication                                                                                |
| `payouts`         | payee, period, currency, gross, fee, net, number of payments, scheduled date, status (`scheduled`, `paid`, `failed`); unique per payee, period and currency |

## Endpoints

Through the gateway these are under `/api/payments...`.

| Method and path                                  | Who                                         | What                                                                                                     |
| ------------------------------------------------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `POST /payments/webhook`                         | Stripe                                      | signed by Stripe (`Stripe-Signature`), no user token                                                     |
| `GET /payments/:id`                              | the payer, admin                            | one payment                                                                                              |
| `POST /payments/:id/refund`                      | admin                                       | `{ amount? }` (everything left when omitted); optional `Idempotency-Key` header                          |
| `GET /payments/payouts?payeeId=`                 | owner of the salon or barber profile, admin | payouts                                                                                                  |
| `POST /payments/payouts/run`                     | admin                                       | `{ periodStart, periodEnd }` computes the payouts of a period                                            |
| `PATCH /payments/payouts/:id`                    | admin                                       | `{ status: paid \| failed }`                                                                             |
| `GET /payments/reports/reconciliation?from=&to=` | admin                                       | ledger totals for a period                                                                               |
| `POST /internal/payments/intents`                | booking-service                             | `{ bookingId, userId, payeeId, amount, currency, idempotencyKey }` → the payment with its `clientSecret` |
| `POST /internal/payments/:id/sync`               | booking-service                             | ask Stripe for the current status                                                                        |
| `GET /internal/payments?bookingId=`              | booking-service                             | the payments of a booking                                                                                |

## Events

| Publishes          | When                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------- |
| `PaymentSucceeded` | Stripe confirms a payment                                                                            |
| `PaymentFailed`    | Stripe reports a failure or a cancellation                                                           |
| `RefundProcessed`  | a refund succeeded (through us or from the Stripe dashboard), with the refunded total and the reason |
| `RefundFailed`     | Stripe refused a refund the saga asked for                                                           |

All of them go to booking-service.

| Consumes          | Effect                                                     |
| ----------------- | ---------------------------------------------------------- |
| `RefundRequested` | refunds the amount once per idempotency key (booking saga) |

Events are written to the `outbox_events` table in the transaction of the change, then published to RabbitMQ by
the outbox relay started in `server.ts` (see [the shared package](../shared/README.md#events-events)). Its queue is `mirona.payment`.

## Trying payments locally

1. Put your Stripe **test** keys in `infra/.env` (or the service's `.env`): `STRIPE_SECRET_KEY=sk_test_...`.
2. Forward webhooks with the Stripe CLI and copy the `whsec_...` it prints into `STRIPE_WEBHOOK_SECRET`:
   `stripe listen --forward-to localhost:8080/api/payments/webhook`
   (or `localhost:5006/payments/webhook` when the service runs outside Docker).
3. Book online; confirm the payment in the app with a test card such as `4242 4242 4242 4242`, or with
   `stripe payment_intents confirm <id> --payment-method pm_card_visa`.

## Settings

Besides the [common variables](../shared/README.md#environment-envts):

| Variable                | Default    | Meaning                                                           |
| ----------------------- | ---------- | ----------------------------------------------------------------- |
| `PORT`                  | `5006`     |                                                                   |
| `CORS_ORIGINS`          |            | front ends allowed; **required in production**                    |
| `STRIPE_SECRET_KEY`     |            | **required in production**; online payment answers 503 without it |
| `STRIPE_WEBHOOK_SECRET` |            | verifies webhooks; **required in production**                     |
| `PLATFORM_FEE_PERCENT`  | `10`       | commission kept by the platform (0 to 50)                         |
| `PAYOUT_DELAY_DAYS`     | `7`        | payouts are scheduled this long after the period                  |
| `PROFILE_SERVICE_URL`   | (required) | who owns a payee (who may see the payouts)                        |

## Commands

```bash
npm run dev -w @mirona/payment-service
npm run test -w @mirona/payment-service
npm run db:migrate -w @mirona/payment-service -- --name <change>
```
