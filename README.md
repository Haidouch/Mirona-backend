# Mirona backend

Mirona is a booking platform for barbers and hair salons. Clients search for a barber or a salon, pick a
service and a time slot, book it, pay online or at the salon, then leave a review. Barbers and salons manage
their profile, services, prices, opening hours and agenda. Admins moderate the platform.

This repository is the backend: six microservices behind an Nginx API gateway, exchanging events through
RabbitMQ, built from the specification `barber.pdf` (chapters 3 to 9; chapter numbers are quoted as "spec x.y"
in the code and in these documents). The gateway also serves the web build of the app (the Mirona-mobile
repository, next to this one).

- **Stack:** Node.js 22, TypeScript, Express 5, Zod, Prisma 6 on PostgreSQL 16, RabbitMQ 4, Redis, Nginx, Docker
- **Providers:** Stripe (test mode), Cloudinary (media), SMTP (e-mails), Twilio (SMS), Google sign-in
- **Tests:** Vitest + Supertest against a real Postgres, plus an end-to-end test through the gateway

---

## Contents

- [Architecture](#architecture)
- [Services](#services)
- [Repository layout](#repository-layout)
- [How the services talk to each other](#how-the-services-talk-to-each-other)
- [API documentation (Swagger)](#api-documentation-swagger)
- [API conventions](#api-conventions)
- [Security](#security)
- [Running the platform with Docker](#running-the-platform-with-docker)
- [Local development](#local-development)
- [Tests and quality checks](#tests-and-quality-checks)
- [Distributed-systems patterns](#distributed-systems-patterns)

---

## Architecture

```mermaid
flowchart LR
  apps["iOS and Android apps"] --> gw["Nginx gateway :8080"]
  browser["Browser"] --> gw
  stripe["Stripe"] -- "webhooks" --> gw
  gw -- "/" --> web["web app (nginx)"]

  gw -- "/api" --> auth["auth-service :5005"]
  gw -- "/api" --> profile["profile-service :5002"]
  gw -- "/api" --> schedule["schedule-service :5003"]
  gw -- "/api" --> booking["booking-service :5001"]
  gw -- "/api" --> payment["payment-service :5006"]
  gw -- "/api" --> search["search-service :5004"]

  booking -- "REST" --> profile
  booking -- "REST" --> schedule
  booking -- "REST" --> payment
  booking -- "REST" --> auth
  schedule -- "REST" --> profile
  payment -- "REST" --> profile
  profile -- "REST" --> auth
  search -- "REST (reindex)" --> profile

  auth & profile & schedule & booking & payment -. "outbox relay" .-> mq{{"RabbitMQ<br/>mirona.events"}}
  mq -. "queues" .-> profile & schedule & booking & payment & search

  auth --- authdb[("auth_db")]
  auth --- redis[("Redis")]
  profile --- profiledb[("profile_db")]
  schedule --- scheduledb[("schedule_db")]
  booking --- bookingdb[("booking_db")]
  payment --- paymentdb[("payment_db")]
  search --- searchdb[("search_db")]
```

The main decisions, and why:

| Decision                                                                            | Why                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **One database per service** (one Postgres server, one database and one login each) | A service can only read and write its own data, so services can change their schema and be deployed independently. A login cannot even connect to another service's database.                                                                                |
| **Synchronous REST between services** (`/internal/*`)                               | Used when the caller needs an answer now (for example "lock this slot", "create a payment intent"). Simple to run and to debug while the platform is young.                                                                                                  |
| **Events through RabbitMQ** (`BookingCreated`, `ProfileUpdated`, ...)               | Used when other services must react, without the publisher knowing or waiting for them. A consumer that is down gets its messages when it comes back; one that keeps failing on a message sends it to a dead-letter queue instead of blocking the others.    |
| **Transactional outbox**                                                            | An event is written in the same database transaction as the change it describes, then published by a relay. A change is never saved without its event, and an event never announces a change that was rolled back.                                           |
| **An orchestrated saga for bookings**                                               | booking-service drives a booking and its compensations: a cancellation sends `SlotReleaseRequested` to schedule-service and `RefundRequested` to payment-service, as commands that are delivered until done, even if those services are down at that moment. |
| **RS256 tokens** issued by auth-service                                             | Every service checks access tokens itself with the public key (`/.well-known/jwks.json`); no shared secret to leak. The gateway also asks auth-service about each token, so a logout or a suspension takes effect at once.                                   |
| **Layered services** (domain / application / infrastructure / presentation)         | Business rules don't depend on Express, Prisma or Stripe; providers sit behind small interfaces and are replaced by fakes in tests.                                                                                                                          |
| **Rules enforced by the database where it matters**                                 | No double booking (Postgres exclusion constraint), an append-only payment ledger (trigger), idempotency keys (unique constraints). They hold even with concurrent requests and several replicas.                                                             |

## Services

| Service                                                | Port | Spec | Owns                                                                                                       | In short                                                                                                  |
| ------------------------------------------------------ | ---- | ---- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [auth-service](backend/auth-service/README.md)         | 5005 | 3    | users, sessions, OTP codes, login audit                                                                    | Sign-up, sign-in (password, one-time code, Google), MFA, tokens, roles, account deletion                  |
| [profile-service](backend/profile-service/README.md)   | 5002 | 4    | barber and salon profiles, services and prices, locations, hours, media, members, reviews, client profiles | The public catalogue and what barbers and salons manage                                                   |
| [schedule-service](backend/schedule-service/README.md) | 5003 | 5    | working hours, exceptions (days off), slot reservations                                                    | Available slots, and locks so a slot is never booked twice                                                |
| [booking-service](backend/booking-service/README.md)   | 5001 | 6    | bookings and their history                                                                                 | The booking lifecycle: create, pay, confirm, reschedule, cancel with refund, complete, no-show, reminders |
| [payment-service](backend/payment-service/README.md)   | 5006 | 8    | payment intents, ledger, Stripe webhooks, payouts                                                          | Stripe payments and refunds, payouts to barbers and salons, reconciliation                                |
| [search-service](backend/search-service/README.md)     | 5004 | 7    | a read-only search index                                                                                   | Full-text, geographic and filtered search with facets and autocomplete                                    |

Shared building blocks live in [`backend/shared`](backend/shared/README.md); Docker, the gateway and the
database set-up live in [`infra`](infra/README.md).

## Repository layout

```
.
├── backend/
│   ├── shared/              @mirona/shared: code every service uses (HTTP app, errors, validation, tokens,
│   │                        internal client, events, logging, metrics, notifications, test helpers)
│   ├── auth-service/        identity and sessions                         (spec 3)
│   ├── profile-service/     barber and salon profiles, catalogue, reviews  (spec 4)
│   ├── schedule-service/    availability and slot locks                    (spec 5)
│   ├── booking-service/     booking lifecycle                              (spec 6)
│   ├── search-service/      search index                                   (spec 7)
│   ├── payment-service/     payments, refunds, payouts                     (spec 8)
│   ├── e2e/                 end-to-end test of the whole flow, through the gateway (spec 9.3, 10.1)
│   ├── Dockerfile           one image recipe for every service (--build-arg SERVICE=...)
│   └── tsconfig.base.json   TypeScript settings shared by every package
├── infra/
│   ├── docker-compose.yml       the whole platform: Postgres, Redis, Mailpit, six services, gateway
│   ├── docker-compose.dev.yml   development layer: source mounted, hot reload, every port on localhost
│   ├── .env.example             every setting of the platform, documented
│   ├── init-env.mjs             creates infra/.env and each service's .env with fresh secrets
│   ├── nginx/                   the API gateway configuration
│   └── postgres/                creates one database and one login per service
├── .github/workflows/ci.yml  lint, format, types, tests and the six images on every push
├── .gitattributes           LF line endings for the files that run inside containers
├── package.json             npm workspaces root and the scripts below
├── eslint.config.mjs, .prettierrc, .prettierignore, .dockerignore, .gitignore
└── barber.pdf               the specification
```

Every service has the same layout, so moving from one to another is easy:

```
<name>-service/
├── prisma/
│   ├── schema.prisma        the service's tables (its own database only)
│   └── migrations/          SQL migrations, applied with `prisma migrate deploy`
├── src/
│   ├── domain/              business rules with no I/O: policies, state machines, calculations
│   ├── application/         use cases: what the service does, through the ports it is given
│   ├── infrastructure/      adapters to the outside world: Stripe, Cloudinary, Redis, Google, ...
│   ├── presentation/        HTTP: routes, Zod schemas of every request, the event consumer
│   ├── config/env.ts        environment variables, validated at start-up (stricter in production)
│   ├── container.ts         builds the dependencies (the only place that picks real implementations)
│   ├── app.ts               the Express app (middlewares, routes, health, metrics)
│   ├── server.ts            starts the HTTP server, background jobs and graceful shutdown
│   └── db.ts                re-exports this service's own generated Prisma client
├── tests/                   integration tests (real Postgres, fake providers)
├── .env.example             settings for `npm run dev`
├── vitest.config.ts, tsconfig.json, tsconfig.build.json, package.json
└── README.md                what the service does, its endpoints, events and settings
```

Each service generates its Prisma client into its own `generated/prisma` folder (not into the shared
`@prisma/client`), because six services with six schemas share one `node_modules`.

## How the services talk to each other

### Synchronous calls (REST, `/internal/*`)

Internal routes are never exposed by the gateway and require the `x-internal-token` header (the
`INTERNAL_TOKEN` setting, shared by the services). They go through `createServiceClient` from
`@mirona/shared`: timeouts, retries for reads, the request id forwarded, and errors passed back with the
callee's error code (for example `SLOT_UNAVAILABLE`). They are kept for what the client waits for; whatever can
happen a moment later (freeing a slot, refunding) is a command sent through RabbitMQ instead.

| Caller   | Callee   | Endpoint                                                   | Why                                                                    |
| -------- | -------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| booking  | profile  | `GET /internal/services/:id`, `GET /internal/profiles/:id` | price, duration and booking rules (refund policy, manual confirmation) |
| booking  | schedule | `POST /internal/slots/lock`, `lock-series`, `:lockId/book` | hold the slot while the client pays, then book it                      |
| booking  | payment  | `POST /internal/payments/intents`, `:id/sync`              | create the Stripe payment, check its status when an event seems lost   |
| booking  | auth     | `GET /internal/users?ids=`                                 | e-mail and phone for reminders                                         |
| schedule | profile  | `GET /internal/profiles/:id`, `GET /internal/services/:id` | who may edit a barber's hours; service duration                        |
| payment  | profile  | `GET /internal/profiles/:id`                               | who may see a barber's or salon's payouts                              |
| profile  | auth     | `GET /internal/users?ids=`                                 | check the owner when an admin creates a profile for someone            |
| search   | profile  | `GET /internal/search-documents`                           | rebuild the whole index (admin reindex)                                |

### Events

Each event has an id, a type, its source, a date, the request id that caused it (`correlationId`) and a typed
payload (`backend/shared/src/events/contracts.ts`). `EVENT_CONSUMERS` in the same file lists who receives what:
each consuming service's queue is bound to exactly those types.

| Event                                                                                                               | Published by                     | Consumed by      | Effect                                                                                           |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------ |
| `UserCreated`                                                                                                       | auth                             | profile          | creates the client profile                                                                       |
| `UserSuspended` / `UserReactivated`                                                                                 | auth                             | profile          | hides / shows the user's barber or salon profiles                                                |
| `UserDeleted`                                                                                                       | auth                             | profile, booking | deletes the user's profiles and anonymizes their reviews; cancels their upcoming bookings (GDPR) |
| `ProfileUpdated` / `ProfileDeleted`                                                                                 | profile                          | search           | updates / removes the search document (an older state arriving late is ignored)                  |
| `BookingCreated` / `BookingCancelled`                                                                               | booking                          | profile          | booking counter on the profile                                                                   |
| `BookingCompleted`                                                                                                  | booking                          | profile          | the client may now review this visit                                                             |
| `PaymentSucceeded` / `PaymentFailed`                                                                                | payment                          | booking          | confirms the booking / records the failure (the client may pay again until the hold expires)     |
| `SlotReleaseRequested` (saga command)                                                                               | booking                          | schedule         | frees the slot of a cancelled, moved or failed booking                                           |
| `RefundRequested` (saga command)                                                                                    | booking                          | payment          | refunds through Stripe, once per idempotency key                                                 |
| `RefundProcessed` / `RefundFailed`                                                                                  | payment                          | booking          | records the refunded total / records a refund Stripe refused, for support to follow up           |
| `UserVerified`, `ReviewAdded`, `SlotLocked`, `SlotReleased`, `SlotBooked`, `BookingConfirmed`, `BookingRescheduled` | auth, profile, schedule, booking | (none yet)       | published for future consumers (notifications, analytics)                                        |

**How an event travels** (`backend/shared/src/events`):

1. The service writes the event to its own `outbox_events` table **in the transaction of the change**
   (`OutboxEventPublisher`). A rolled-back change takes its event with it.
2. The service's outbox relay (`OutboxRelay`) publishes pending rows in order, a few milliseconds after the
   commit, to the topic exchange `mirona.events` (routing key = event type), with publisher confirms and
   persistent messages. Rows are claimed with `FOR UPDATE SKIP LOCKED`, so several replicas can relay at once.
   While RabbitMQ is down, rows wait and the relay backs off; nothing is lost. Published rows are deleted after
   3 days.
3. Each consuming service has a durable queue `mirona.<service>`. A handler that fails sends the message to
   `mirona.<service>.retry`, which hands it back after a delay (`x-attempts` and `x-last-error` headers);
   after 5 attempts it goes to `mirona.<service>.dlq` for an operator to look at (RabbitMQ console, port 15672).
4. Delivery is at least once, so consumers are idempotent: profile-service records each event id in the same
   transaction as its effect; booking-service claims the event id before running a handler and marks it done
   after (a claim left by a crashed worker is taken over after 2 minutes); schedule-service's release and
   payment-service's refund are idempotent by design (refund idempotency key, unique in the ledger).
5. Logs of a handler carry the `correlationId`: one id follows a request across every service it reaches.

Order is kept per publisher, not guaranteed across retries: a handler that cares (search) compares the event
date with the version it already holds.

### The cancellation saga

```mermaid
sequenceDiagram
  participant C as Client
  participant B as booking-service
  participant MQ as RabbitMQ
  participant S as schedule-service
  participant P as payment-service
  participant Stripe
  C->>B: POST /api/bookings/:id/cancel
  Note over B: one transaction: status cancelled, history,<br/>SlotReleaseRequested, RefundRequested, BookingCancelled
  B-->>C: 200 cancelled (refund in progress)
  B->>MQ: relay publishes the outbox rows
  MQ->>S: SlotReleaseRequested
  S->>S: release the hold (idempotent)
  MQ->>P: RefundRequested (key cancel-<booking id>)
  P->>Stripe: refund, same idempotency key
  P->>MQ: RefundProcessed (or RefundFailed)
  MQ->>B: RefundProcessed
  B->>B: refund amount and history
```

The same commands compensate the other failures: a booking that could not be completed frees its holds, a
moved booking frees its old time, and a payment that arrives after a cancellation is refunded in full
(`late-payment-<booking id>`). A refund Stripe refuses (`RefundFailed`) is written in the booking's history and
logged as an error; a broker or Stripe outage is retried until it works.

### A booking, end to end

1. The client searches (`GET /api/search`) and opens a profile (`GET /api/profiles/:id`).
2. They ask for free slots (`GET /api/schedules/:barberId/available?date=&serviceId=`).
3. They book (`POST /api/bookings` with an `Idempotency-Key` header). booking-service reads the service and the
   rules from profile-service, locks the slot in schedule-service, and:
   - **online payment:** creates a Stripe payment intent and returns its `clientSecret`; the booking stays
     `provisional` for 10 minutes. Stripe's webhook reaches payment-service, which publishes `PaymentSucceeded`;
     booking-service books the slot and confirms. Without payment in time the slot is released.
   - **payment at the salon:** the slot is booked at once and the booking is `confirmed` (or waits for the
     barber when the profile asks for manual confirmation).
4. Reminders go out 24 h and 1 h before (e-mail and SMS).
5. A cancellation refunds according to the profile's policy (spec 6.7) and frees the slot: the booking is
   cancelled at once, the refund and the release follow through RabbitMQ (see the saga above).
6. After the visit the barber marks it `completed` (or `no_show`); the client can leave a review.

## API documentation (Swagger)

Every service documents its own API, generated from its routes (the Zod schemas, the auth checks and roles),
so the documentation can't drift from the code. With the platform running:

| Page                                       | Link                                                |
| ------------------------------------------ | --------------------------------------------------- |
| All six services (pick one in the top bar) | <http://localhost:8080/docs/>                       |
| auth-service                               | <http://localhost:8080/docs/auth/>                  |
| profile-service                            | <http://localhost:8080/docs/profile/>               |
| schedule-service                           | <http://localhost:8080/docs/schedule/>              |
| booking-service                            | <http://localhost:8080/docs/booking/>               |
| payment-service                            | <http://localhost:8080/docs/payment/>               |
| search-service                             | <http://localhost:8080/docs/search/>                |
| The raw OpenAPI 3 documents                | `http://localhost:8080/docs/<service>/openapi.json` |

With `npm run docker:dev` (or `npm run dev`), each service also serves them on its own port:
<http://localhost:5005/docs/> (auth), `5002` (profile), `5003` (schedule), `5001` (booking), `5006` (payment)
and `5004` (search).

To call protected routes from Swagger: `POST /auth/login` in auth-service, copy the `accessToken`, click
**Authorize** and paste it; the token is kept for the other services' pages. Internal routes (`/internal/*`)
are listed for reference: the gateway doesn't expose them.

The docs are on by default and off with `NODE_ENV=production`, unless `API_DOCS=on` (`API_DOCS=off` turns
them off anywhere). Swagger UI itself is loaded from the jsDelivr CDN.

## API conventions

All public routes go through the gateway under `/api/...` (for example `/api/bookings`).

| Topic          | Convention                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication | `Authorization: Bearer <access token>`; access tokens last 15 minutes, refresh tokens 30 days (rotated on every use)                      |
| Success        | `{ "data": ... }`; lists add `"meta": { "page", "size", "total", "totalPages" }`                                                          |
| Errors         | `{ "error": { "code": "SLOT_UNAVAILABLE", "message": "...", "details": [{ "field", "message" }] } }` with the matching HTTP status        |
| Validation     | every body, query and path parameter is checked by a Zod schema before the handler runs (`400 VALIDATION_ERROR` with the fields at fault) |
| Pagination     | `?page=1&size=20` (size up to 100)                                                                                                        |
| Creation       | `201 Created` with a `Location` header                                                                                                    |
| Idempotency    | `POST /api/bookings` requires an `Idempotency-Key` header: the same key returns the same booking                                          |
| Tracing        | every response carries `X-Request-Id`; the id is forwarded between services and appears in every log line                                 |
| Roles          | `client`, `barber`, `salon`, `admin` (a user may hold several)                                                                            |

Every service also answers `GET /health` (alive), `GET /ready` (database reachable) and `GET /metrics`
(Prometheus); the gateway doesn't expose these.

## Security

- Passwords hashed with bcrypt; account locked for 15 minutes after 5 failed attempts in 15 minutes.
- One-time codes: 6 digits, 5 minutes, 5 attempts, at most 5 sends an hour and one a minute.
- Refresh tokens are stored hashed and rotated; reusing an old one revokes the whole session family.
- Logout blacklists the access token (Redis); suspended or deleted accounts are refused at the gateway.
- Optional MFA (TOTP); its secrets are encrypted at rest (AES-256-GCM).
- Rate limits at the gateway (per IP) and on sensitive auth routes.
- Strict validation, security headers (helmet), CORS restricted to `CORS_ORIGINS`, logs with secrets redacted.
- Each service connects with its own database login; internal routes need the internal token and are not
  reachable through the gateway.
- Stripe webhooks are verified by their signature; the payment ledger cannot be updated or deleted.
- In production each service refuses to start without the settings it needs (keys, SMTP, Stripe, ...).

## Running the platform with Docker

Requirements: Docker with Compose v2, and Node.js 22.9+ (only to generate the secrets).

```bash
node infra/init-env.mjs                     # creates infra/.env with fresh secrets (and the services' .env)
# optional: add your Stripe test keys, Cloudinary, SMTP, Twilio and Google settings to infra/.env
npm run docker:up                           # production-like: built images, only the gateway published
npm run docker:down
```

- The web app: <http://localhost:8080>, and the API on the same origin: <http://localhost:8080/api/...>
- Mailpit, which catches every e-mail in development: <http://localhost:8025>
- RabbitMQ console (user `mirona`, password `RABBITMQ_PASSWORD` in `infra/.env`): <http://localhost:15672>
- The first admin is created from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `infra/.env`.

With `NODE_ENV=development` (the default in `.env.example`) the platform starts without Stripe or Cloudinary:
online payment and uploads then answer `503` with a clear error code. Set `NODE_ENV=production` for a
production-like run; each service then checks that its providers are configured. More in
[infra/README.md](infra/README.md).

The web app is built from the Mirona-mobile folder next to this repository (`MOBILE_APP_DIR` in `infra/.env`
if it lives elsewhere): an Expo web export served by nginx, behind the gateway. The build needs a few GB of
free disk for Docker.

## Local development

**Everything in Docker, with hot reload** (closest to the real platform, nothing to install but Docker):

```bash
node infra/init-env.mjs
npm run docker:dev                          # logs in the terminal; Ctrl+C to stop
npm run docker:dev:down                     # remove the containers (add `-- -v` to delete the data too)
```

Your `backend/` folder is mounted into the containers: saving a file restarts that service, and a change in
`backend/shared` is recompiled and picked up by every service. Besides the gateway (8080), each service is
published on localhost (5001 to 5006), as are Postgres (5432), Redis (6379), RabbitMQ (5672, console 15672)
and Mailpit (8025, SMTP 1025).
Details in [infra/README.md](infra/README.md#development-docker-composedevyml).

**Or the services on your machine,** with Postgres, Redis, RabbitMQ, Mailpit and the gateway in Docker
(lighter: no image to build):

```bash
npm ci
node infra/init-env.mjs                     # infra/.env + backend/<service>/.env, with matching secrets
npm run docker:infra                        # Postgres, Redis, RabbitMQ, Mailpit, and the gateway on :8080
npm run build:shared                        # the services use the compiled shared package
npm run db:deploy                           # apply every service's migrations
npm run seed -w @mirona/auth-service        # first admin (optional)

npm run dev:all                             # the six services with hot reload, in one terminal (Ctrl+C stops)
# or one at a time: npm run dev -w @mirona/auth-service
npm run dev -w @mirona/shared               # recompiles shared on change (restart the services to pick it up)
```

The gateway then serves the app from the Expo development server: run `npx expo start --web` in Mirona-mobile and
open <http://localhost:8080>. Running `node infra/init-env.mjs` again after an update adds the new settings to
your existing `.env` files (and generates their secrets) without touching the others.

On Windows, keep `127.0.0.1` rather than `localhost` in the services' `.env`: Postgres and RabbitMQ are
published on IPv4 only, and `localhost` tries IPv6 first, which costs about 2 s per new database connection.

Stop the containers with `npm run docker:dev:down`.

Both use the same development database, so you can switch between them.

Changing a service's tables: edit its `prisma/schema.prisma`, then
`npm run db:migrate -w @mirona/<name>-service -- --name <what-changed>` writes and applies the migration.

## Tests and quality checks

| Command                                   | What it does                                                                                                                                  |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                | every service's integration tests (see below)                                                                                                 |
| `npm run test -w @mirona/booking-service` | one service's tests                                                                                                                           |
| `npm run test:e2e`                        | the full flow through a running gateway (`E2E_BASE_URL`, default `http://localhost:8080`, and `MAILPIT_URL`, default `http://localhost:8025`) |
| `npm run lint`                            | ESLint on all the TypeScript                                                                                                                  |
| `npm run format` / `npm run format:check` | Prettier                                                                                                                                      |
| `npm run typecheck`                       | TypeScript on every package                                                                                                                   |
| `npm run build`                           | compiles shared and every service                                                                                                             |

The integration tests run against a real PostgreSQL. Each run creates its own database, applies the migrations
and drops it at the end, so runs never interfere. Start a throwaway server once:

```bash
docker run -d --name mirona-test-pg -p 127.0.0.1:5440:5432 -e POSTGRES_PASSWORD=test postgres:16-alpine
```

(or point `TEST_PG_SERVER` at another server, for example `postgresql://postgres:secret@localhost:5432`).
The RabbitMQ tests of `@mirona/shared` (routing, retry, dead-letter queue) run when `RABBITMQ_TEST_URL` is set,
for example `amqp://mirona:<RABBITMQ_PASSWORD>@127.0.0.1:5672` with `npm run docker:infra` up; they use their own
exchange and queues and delete them afterwards.
Stripe, Cloudinary, Google, SMTP and Twilio are replaced by fakes; the other services are replaced by in-memory
doubles of their clients.

The end-to-end test (`backend/e2e`) signs up a barber and two clients (reading their codes from Mailpit),
publishes a barber profile, finds it through search, books, checks the double-booking protection and
idempotency, cancels (and waits for the saga to free the slot), logs out and deletes an account, all through
the gateway.

### Continuous integration (`.github/workflows/ci.yml`)

Every pull request to `main` runs three jobs on GitHub Actions, and `main` is checked again after each merge:

| Job                            | What it does                                                                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lint, types, build and tests   | ESLint, Prettier, TypeScript, the compiled build, then every service's tests against a PostgreSQL and the broker tests against a RabbitMQ                                       |
| End-to-end through the gateway | the set-up of a developer's machine (`init-env.mjs`, then Postgres, Redis, RabbitMQ, Mailpit and the gateway in Docker, and the six compiled services), then `npm run test:e2e` |
| Docker image (one per service) | builds each service's production image from `backend/Dockerfile`                                                                                                                |

A new push to the same pull request cancels the run in progress. To make these checks a condition of merging,
protect `main` in the repository settings (Settings > Branches > Add branch ruleset, or Branch protection rule):
require a pull request before merging and require the status checks **Lint, types, build and tests**,
**End-to-end through the gateway** and the six **Docker image** checks (they appear in the list after the first
run). On a private repository this needs a GitHub Pro, Team or Enterprise plan; on GitHub Free the checks still
run on every pull request, but nothing blocks the merge.

## Distributed-systems patterns

| Pattern                               | Status | Where                                                                                                    |
| ------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------- |
| Message broker (RabbitMQ)             | done   | `backend/shared/src/events/broker.ts`: topic exchange, a queue per service, retry and dead-letter queues |
| Transactional outbox                  | done   | `outbox_events` in each publishing service, `backend/shared/src/events/outbox.ts`                        |
| Idempotent consumers (inbox)          | done   | `processed_events` in profile and booking, idempotency keys in payment                                   |
| Orchestrated saga for booking/payment | done   | `booking-service/src/application/lifecycle.ts` (commands), payment and schedule `consumers.ts`           |
| Circuit breaker, bulkhead             | next   | inside `createServiceClient` (`backend/shared/src/internal/client.ts`)                                   |
| Distributed tracing (OpenTelemetry)   | next   | request ids already flow through every call, event and log line                                          |
| Dedicated search engine (OpenSearch)  | next   | behind search-service's API, fed by the same events                                                      |
| Service discovery, Kubernetes         | next   | the services are stateless and configured only by environment variables                                  |
