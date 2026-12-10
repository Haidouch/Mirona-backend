# Mirona

Mirona is a booking platform for barbers and hair salons. A client finds a barber or a salon near them, picks a
service and a time, pays online or at the salon, and leaves a review after the visit. Barbers and salons run
their agenda, prices and public page from the same app; admins moderate the platform.

This document is the short overview. The technical guide (running, testing, every endpoint and setting) is the
[README](README.md), with one README per service.

## Who does what

| Role          | Main features                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Client        | search by name, service, city, distance, price, rating or "open now"; book a slot, alone or every few weeks; pay with Stripe or at the salon; cancel or move a booking; review |
| Barber, salon | public page (services, prices, photos, address, opening hours, team); agenda and days off; accept or decline requests; mark visits done or missed; payouts                     |
| Admin         | suspend or delete accounts, moderate profiles and reviews, refunds, payout runs, payment reconciliation                                                                        |

Around these: e-mail and SMS verification, optional two-factor sign-in, Google sign-in, reminders 24 h and 1 h
before each visit, a refund policy per salon, and account deletion that follows GDPR.

## The projects

| Project                    | What it is                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Mirona-backend (this repo) | six microservices, the API gateway, the message broker and the Docker set-up                                     |
| Mirona-mobile              | the iOS and Android app, built with Expo, also exported for the web and served by the gateway (separate project) |

## Architecture at a glance

```mermaid
flowchart LR
  app["Mobile and web app"] --> gw["Nginx gateway"]
  gw --> svc["auth · profile · schedule<br/>booking · payment · search"]
  svc <-. "events" .-> mq{{"RabbitMQ"}}
  svc --- db[("one PostgreSQL<br/>database per service")]
  svc --- ext["Stripe · Cloudinary · SMTP · Twilio · Google"]
```

- **Six services, one database each.** auth, profile, schedule, booking, payment and search own their data; no
  service reads another one's tables.
- **REST when the client is waiting, events otherwise.** Holding a slot or creating a payment is a direct call;
  everything that can happen a moment later (updating search, counting bookings, refunds, freeing a slot) goes
  through RabbitMQ.
- **No lost event.** Each service writes its events in the same database transaction as the change, then
  publishes them (transactional outbox). Consumers are idempotent, so a message delivered twice has no extra
  effect.
- **Bookings as a saga.** booking-service drives a booking from the slot hold to the payment, and undoes the
  steps that already happened when something fails or the client cancels.
- **One entry point.** The Nginx gateway checks tokens, limits request rates, and serves both the API and the
  web build of the app on the same address.

## Stack

Node.js 22, TypeScript, Express 5, Zod, Prisma 6, PostgreSQL 16 (full-text, trigram and geographic search),
RabbitMQ 4, Redis, Nginx, Docker Compose, Vitest. The app: Expo SDK 58, React Native, expo-router, TanStack Query.

## Status

- All six services are built from the specification ([barber.pdf](barber.pdf), chapters 3 to 9), with
  integration tests against a real PostgreSQL, broker tests against a real RabbitMQ, and an end-to-end test of
  the whole booking flow through the gateway.
- Continuous integration runs lint, type checks and tests on every push (`.github/workflows/ci.yml`).
- The platform runs without external accounts in development (e-mails caught by Mailpit, SMS in the logs).
  Real payments, uploads, SMS and Google sign-in need their API keys in `infra/.env`.

## Next steps

| Topic           | Plan                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------- |
| Provider keys   | Stripe, Cloudinary, SMTP, Twilio and Google accounts for a staging environment                      |
| Time zones      | Morocco moved to GMT on 20 September 2026; run the services on a Node.js with tzdata 2026c or later |
| Resilience      | circuit breakers and bulkheads in the service-to-service client                                     |
| Observability   | OpenTelemetry tracing; request ids already follow every call and event                              |
| Search at scale | OpenSearch behind the same search API, fed by the same events                                       |
| Deployment      | Kubernetes manifests; the services are stateless and configured by environment variables only       |
