# booking-service

The heart of the platform (spec 6): a client books a service with a barber at a time, pays online or at the
salon, and the booking lives until the visit, a cancellation or a no-show. This service orchestrates the
others: it reads the offer from profile-service, holds the time in schedule-service and takes payment through
payment-service.

**Port** 5001 · **Database** `booking_db` · **Also uses** SMTP and Twilio (reminders)

## What it does

- **Booking** a service with a barber (directly or in a salon) at a free time, with one of two payment modes:
  - `online`: the slot is held for 10 minutes and a Stripe payment intent is created; the app confirms the
    payment with the returned `clientSecret`. The booking is `provisional` until `PaymentSucceeded`, then
    `confirmed`. If the hold expired before the payment arrived, the service tries to take the time again; if
    someone else got it, the client is refunded in full.
  - `at_salon`: the slot is booked at once and the booking is `confirmed`.
- **Manual confirmation:** when the profile asks for it, the booking waits for the barber (`confirm` or
  `decline`); a request unanswered for 24 hours is cancelled.
- **Recurring bookings** (spec 5.3): the same time every 1 to 8 weeks, 2 to 12 times, paid at the salon; all
  the slots are held together or none is.
- **Idempotency:** `POST /bookings` requires an `Idempotency-Key` header. Sending the same request again (a
  retry after a network error, a double tap) returns the same booking and the same payment, never a second one.
- **Rescheduling:** the new time is held first, then the old one is freed. A client may move a booking up to
  2 hours before it, 3 times at most; staff have no such limit.
- **Cancellation** by the client, the barber or salon (decline), an admin or the system, with the refund policy
  saved on the booking when it was made (spec 6.7): by default full refund up to 24 h before, 50 % up to 2 h
  before, nothing after. When the salon, an admin or the system cancels, the client gets everything back.
  The booking is cancelled at once; the refund and the release of the slot follow (see the saga below).
- **After the visit:** staff mark it `completed` (the client can then review it) or `no_show`. A client with 2
  no-shows in 90 days must pay online.
- **Reminders** 24 h and 1 h before, by e-mail and SMS (spec 6.3). The SMS is a bonus: when it fails, the
  e-mail is not sent twice.
- **History:** every change of a booking is recorded (who, when, what).
- **Access:** clients see their own bookings, barbers and salons their agenda, admins everything.
- **GDPR:** when a user deletes their account, their upcoming bookings are cancelled and refunded.

### Statuses

```
provisional ──► confirmed ──► completed
     │              │    └──► no_show
     └──────────────┴───────► cancelled
```

A change of status only applies if nobody changed the booking in the meantime (conditional update), so two
people acting at the same moment can't, for example, both cancel and complete it.

### The booking saga

booking-service orchestrates each booking. What the client waits for is synchronous (hold the slot, create the
payment); the compensations are **commands written to the outbox in the transaction of the change**, so they
are delivered through RabbitMQ until done, even if schedule-service or payment-service is down at that moment:

| When                                         | In the same transaction                                                        | Then                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| a booking is cancelled                       | status, history, `SlotReleaseRequested`, `RefundRequested` (key `cancel-<id>`) | `RefundProcessed` sets the refunded total, `RefundFailed` is recorded |
| a booking can't be completed (slot taken...) | cancelled, `SlotReleaseRequested` for every hold taken                         | the holds are freed                                                   |
| a booking is moved                           | new time, history, `SlotReleaseRequested` for the old hold                     | the old time is freed                                                 |
| a payment arrives after the cancellation     | `RefundRequested` for the full price (key `late-payment-<id>`)                 | `RefundProcessed` (`late_payment_refunded` in the history)            |

The history shows each step: `cancelled`, `refund_requested`, then `refunded` or `refund_failed` (a refund
Stripe refused, logged as an error for support). The idempotency keys make a repeated command harmless.

Events are received from the queue `mirona.booking`. Its handlers call other services, so they can't run in
one transaction: each event id is claimed in `processed_events` before the handler runs and marked processed
after; a failure gives the claim back for RabbitMQ's retry, and a claim left by a crashed worker is taken over
after 2 minutes.

### Background jobs

Every `SWEEP_INTERVAL_MS` (one minute by default):

1. **Expired holds:** online bookings still `provisional` after their hold. payment-service is asked first, in
   case the payment event got lost; unpaid ones are cancelled and their slot released.
2. **Unanswered requests:** bookings waiting for the barber for more than `BARBER_RESPONSE_HOURS` are
   cancelled (and their slot released).
3. **Reminders** that are due.

## Folder structure

```
src/
├── domain/policy.ts          the rules with no I/O: refund amount, allowed status changes, the views
├── application/
│   ├── ports.ts              what it asks other services synchronously (Catalog, Scheduler, Payments,
│   │                         Directory) and their HTTP implementations
│   ├── deps.ts               what the use cases need, with a clock (tests move time)
│   ├── bookings.ts           create (idempotent, with clean-up on failure), read, list, who is acting
│   ├── lifecycle.ts          confirm, decline, cancel (with the saga's commands), reschedule, complete,
│   │                         no-show, payment results
│   └── automation.ts         event handlers (with the claim/processed inbox) and the background jobs
├── presentation/routes.ts    routes, Zod schemas
└── config/env.ts, container.ts, app.ts, server.ts (runs the jobs), db.ts
tests/
├── fakes.ts                  in-memory doubles of profile, schedule, payment and auth
└── bookings.test.ts          the whole lifecycle against a real database
```

## Data (`prisma/schema.prisma`)

| Table              | Holds                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bookings`         | client, barber, salon, payee, service (name and price copied at booking time), start and end, status, payment mode and payment id, hold and lock ids, awaiting barber, refund policy at booking time, idempotency key (unique per client), series id, reschedule count, refunded amount, cancellation reason and author, reminders sent, dates |
| `booking_history`  | every change: action, author, details                                                                                                                                                                                                                                                                                                          |
| `processed_events` | events received: claimed when the handler starts, stamped when it succeeded (idempotency)                                                                                                                                                                                                                                                      |
| `outbox_events`    | events and saga commands to publish, written with the change; deleted 3 days after publication                                                                                                                                                                                                                                                 |

The price and the refund policy are copied onto the booking: a later price change or policy change doesn't
affect a booking already made.

## Endpoints

Through the gateway these are under `/api/bookings...`. All need a signed-in user.

| Method and path                 | Who                                | What                                                                                                                                                   |
| ------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /bookings`                | client                             | `{ barberId, serviceId, startsAt, paymentMode, recurrence? }` + `Idempotency-Key` header → `{ booking, payment? }` (`payment.clientSecret` for Stripe) |
| `GET /bookings`                 | everyone (own scope)               | filters `userId`, `barberId`, `salonId`, `status`, `from`, `to`, pages                                                                                 |
| `GET /bookings/:id`             | client, its barber or salon, admin | one booking with its history                                                                                                                           |
| `POST /bookings/:id/cancel`     | client, staff, admin               | `{ reason? }`, refund by policy                                                                                                                        |
| `POST /bookings/:id/reschedule` | client, staff, admin               | `{ startsAt }`                                                                                                                                         |
| `POST /bookings/:id/confirm`    | barber or salon                    | accept a request that needs confirmation                                                                                                               |
| `POST /bookings/:id/decline`    | barber or salon                    | refuse it (full refund)                                                                                                                                |
| `POST /bookings/:id/complete`   | barber or salon                    | after the start time                                                                                                                                   |
| `POST /bookings/:id/no-show`    | barber or salon                    | after the start time                                                                                                                                   |

Errors the apps should expect: `409 SLOT_UNAVAILABLE` (someone took the time), `403 PREPAYMENT_REQUIRED`
(too many no-shows), `400 TOO_LATE_TO_RESCHEDULE`, `400 TOO_MANY_RESCHEDULES`, `409 INVALID_TRANSITION`,
`503 PAYMENTS_UNAVAILABLE` (Stripe not configured).

## Events

| Publishes              | When                                                                       |
| ---------------------- | -------------------------------------------------------------------------- |
| `BookingCreated`       | a booking is made                                                          |
| `BookingConfirmed`     | paid online, accepted by the barber, or confirmed at once                  |
| `BookingRescheduled`   | moved to another time                                                      |
| `BookingCancelled`     | cancelled, with the reason and the refund asked for                        |
| `BookingCompleted`     | the visit took place                                                       |
| `SlotReleaseRequested` | saga command to schedule-service: free a hold                              |
| `RefundRequested`      | saga command to payment-service: refund an amount, with an idempotency key |

| Consumes           | Effect                                                                             |
| ------------------ | ---------------------------------------------------------------------------------- |
| `PaymentSucceeded` | the hold becomes a booking and it is confirmed (or refunded if the time was lost)  |
| `PaymentFailed`    | recorded; the client may pay again until the hold expires                          |
| `RefundProcessed`  | records the refunded total (the saga's refunds, an admin's, or one made in Stripe) |
| `RefundFailed`     | records a refund Stripe refused, for support to follow up                          |
| `UserDeleted`      | cancels and refunds the user's upcoming bookings                                   |

## Settings

Besides the [common variables](../shared/README.md#environment-envts):

| Variable                                                                                 | Default           | Meaning                                                     |
| ---------------------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------- |
| `PORT`                                                                                   | `5001`            |                                                             |
| `CORS_ORIGINS`                                                                           |                   | front ends allowed; **required in production**              |
| `AUTH_SERVICE_URL`, `PROFILE_SERVICE_URL`, `SCHEDULE_SERVICE_URL`, `PAYMENT_SERVICE_URL` | (required)        | the services it calls                                       |
| `PAYMENT_HOLD_MS`                                                                        | `600000` (10 min) | how long an online booking waits for its payment            |
| `BARBER_RESPONSE_HOURS`                                                                  | `24`              | how long a request waits for the barber                     |
| `RESCHEDULE_MIN_HOURS`                                                                   | `2`               | a client can't move a booking later than this before it     |
| `MAX_RESCHEDULES`                                                                        | `3`               | how many times a client may move a booking                  |
| `NO_SHOW_LIMIT`                                                                          | `2`               | no-shows in 90 days after which online payment is required  |
| `SWEEP_INTERVAL_MS`                                                                      | `60000`           | how often the background jobs run                           |
| `APP_NAME`                                                                               | `Mirona`          | in reminders                                                |
| `SMTP_*`                                                                                 |                   | reminders by e-mail; **`SMTP_HOST` required in production** |
| `TWILIO_*`                                                                               |                   | reminders by SMS (optional)                                 |

## Commands

```bash
npm run dev -w @mirona/booking-service
npm run test -w @mirona/booking-service
npm run db:migrate -w @mirona/booking-service -- --name <change>
```
