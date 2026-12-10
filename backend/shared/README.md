# @mirona/shared

Code that every service uses, so the six services behave the same way: same HTTP set-up, same error format,
same validation, same token checks, same way of calling each other and of publishing events.

It contains no business rules: those belong to the services. A service imports it as a normal package
(`import { validate, notFound } from '@mirona/shared'`); it is compiled to `dist/` with `npm run build:shared`.

## Folder structure

```
src/
├── index.ts               everything the package exports
├── errors.ts              AppError and helpers: badRequest, validationError, unauthorized, forbidden,
│                          notFound, conflict, tooManyRequests, upstreamError
├── env.ts                 baseEnvSchema (the variables every service has) and parseEnv
├── logger.ts              pino logger that never logs secrets (auth headers, cookies, passwords, tokens, codes)
├── context.ts             the current request id, available anywhere (AsyncLocalStorage)
├── notify.ts              e-mail (SMTP, nodemailer) and SMS (Twilio) senders, with log-only and recording fakes
├── testing.ts             createTestTokens(): a key pair and a signer for tests
├── http/
│   ├── app.ts             createServiceApp() and finishApp(): the Express app of every service
│   ├── validate.ts        validate({ params, query, body }) with Zod, and input(res) to read the parsed values
│   ├── respond.ts         ok, created, page, noContent, pageQuery
│   ├── errorHandler.ts    turns any error into the JSON error format; 404 for unknown routes
│   └── openapi.ts         OpenAPI documents generated from the routes, and Swagger UI at /docs/
├── auth/
│   └── tokens.ts          createTokenVerifier (RS256 with JWKS), authenticate / optionalAuth, requireRoles
├── internal/
│   └── client.ts          createServiceClient (service-to-service REST) and requireInternalToken
└── events/
    ├── contracts.ts       every event type and its payload, and EVENT_CONSUMERS (who receives what)
    ├── publisher.ts       EventPublisher, OutboxEventPublisher, RecordingEventPublisher, dispatchEvent
    ├── outbox.ts          OutboxRelay: publishes the outbox_events rows, in order
    ├── broker.ts          RabbitMqEventBus: the exchange, the queues, retries and dead letters
    └── runtime.ts         startEventing(): wires the three together for a service
```

Tests sit next to the code (`*.test.ts`) and are left out of the build.

## What each part gives a service

### The HTTP app (`http/app.ts`)

`createServiceApp({ name, logger, corsOrigins, ready, trustProxy, beforeJson })` returns an Express app with:

- request logging (pino-http) and a request id: the incoming `X-Request-Id` if valid, a new UUID otherwise,
  sent back in the response and kept in the request context, so every log line and every call to another
  service carries it;
- Prometheus metrics: `GET /metrics` with the default Node metrics and `http_request_duration_seconds`
  by method, route and status;
- `GET /health` (the process is alive) and `GET /ready` (calls `ready()`, typically a `SELECT 1`);
- security headers (helmet), no `X-Powered-By`, CORS for the origins listed in `CORS_ORIGINS` only;
- a JSON body parser limited to 100 kB (`beforeJson` lets payment-service mount Stripe's raw-body webhook
  first).

After adding its routes, a service calls `finishApp(app)`, which adds the 404 handler and the error handler.

### Errors (`errors.ts`, `http/errorHandler.ts`)

Throw an `AppError(status, code, message, details?)`, or one of the helpers, anywhere; Express 5 forwards
errors from async handlers. The client always gets:

```json
{
  "error": {
    "code": "SLOT_UNAVAILABLE",
    "message": "...",
    "details": [{ "field": "startsAt", "message": "..." }],
    "requestId": "..."
  }
}
```

The handler also maps invalid JSON (400 `INVALID_JSON`), bodies over the limit (413), upload errors
(413 `FILE_TOO_LARGE`, 400 `INVALID_UPLOAD`) and Prisma's unique, foreign-key and not-found errors
(409 / 409 / 404). Anything else is a 500 `INTERNAL_ERROR`: logged in full, never sent to the client.

### Validation and responses (`http/validate.ts`, `http/respond.ts`)

```ts
const body = z.object({ name: z.string().min(2) }).strict();

router.post('/items', validate({ body }), async (_req, res) => {
  const { name } = input<typeof body>(res).body; // typed and cleaned (trimmed, coerced, defaults applied)
  created(res, `/items/${id}`, item); // 201 + Location + { data }
});
```

Validation failures answer `400 VALIDATION_ERROR` with one entry per field at fault. `pageQuery` parses
`page` and `size` (1 to 100); `page(res, items, query, total)` adds the `meta` block.

### Tokens and roles (`auth/tokens.ts`)

- `createTokenVerifier({ jwks, issuer, audience })` checks RS256 access tokens with auth-service's public keys
  (fetched from `AUTH_JWKS_URL` and cached), or with a local key set in tests.
- `createAuthMiddleware(verify)` gives `authenticate` (a valid token is required, `req.user` is set) and
  `optionalAuth` (anonymous allowed; a bad token is still refused).
- `requireRoles('admin', ...)` answers 403 unless the user has one of the roles; `hasRole` and `currentUser`
  help inside handlers.
- Roles: `client`, `barber`, `salon`, `admin`.

### Calling another service (`internal/client.ts`)

```ts
const profiles = createServiceClient({ name: 'profile-service', baseUrl, internalToken });
const service = await profiles.get<ServiceInfo>(`/internal/services/${id}`);
```

- sends the `x-internal-token` header and the current request id; times out after 3 s by default;
- retries reads (GET) twice with a short back-off; never retries writes, which may already have been applied;
- a 4xx answer becomes an `AppError` with the callee's status and code, so the caller can react
  (for example to `SLOT_UNAVAILABLE`);
- a 503 with an error code (a feature that isn't configured, such as `PAYMENTS_UNAVAILABLE`) is passed on as is;
- a crash, a timeout or an unreachable service becomes `503 UPSTREAM_UNAVAILABLE`, without the callee's details.

`requireInternalToken(token)` protects a service's `/internal/*` routes (constant-time comparison, 403 otherwise).

### Events (`events/`)

- `contracts.ts` is the single list of events and their payloads (`EventPayloads`), plus the shapes shared by
  several services (`SearchDocument`, `BookingSnapshot`). `EVENT_CONSUMERS` says which services receive each
  event: each consumer's queue is bound to those types. `*Requested` events are the booking saga's commands.
- `OutboxEventPublisher(db, source)` is what services use: `events.publish(type, data, tx)` writes the event
  (`id`, `type`, `source`, `occurredAt`, `correlationId` = the current request id, `data`) to the service's
  `outbox_events` table **with the transaction `tx`**, so the event exists if and only if the change does.
  Without `tx` it writes on its own (for changes that are a single statement).
- `OutboxRelay` publishes the pending rows in order (`FOR UPDATE SKIP LOCKED`, so replicas can share the work),
  marks them, retries with a back-off while the broker is away, and deletes published rows after 3 days. It is
  woken right after each write and polls every second.
- `RabbitMqEventBus` is the broker side: a durable topic exchange `mirona.events` (routing key = event type),
  confirmed persistent publishing, and for a consuming service the queues `mirona.<service>` (prefetch 1),
  `.retry` (TTL, then back to the main queue) and `.dlq` (after 5 attempts, with `x-attempts` and
  `x-last-error`). It reconnects by itself with a back-off.
- `dispatchEvent(handlers, event)` runs the handler of an event with its `correlationId` as the request id, so
  logs and calls made by the handler carry it. Handlers must be idempotent: delivery is at least once.
- `startEventing({ service, rabbitmqUrl, logger, outbox, handlers })` starts all of it from a service's
  `server.ts`, and `stop()` drains it on shutdown.
- For tests: `RecordingEventPublisher` collects events in memory (`ofType('BookingCreated')`), and
  `testEvent(type, data)` builds an envelope to hand to `dispatchEvent` with a service's handlers.
- `transactionOptions` is the Prisma setting every service uses: interactive transactions wait up to 5 s for a
  pool connection (Prisma's 2 s default turns a busy moment into errors now that every write is one).

The RabbitMQ tests (`broker.integration.test.ts`) run when `RABBITMQ_TEST_URL` is set, on their own exchange
and queues.

### Notifications (`notify.ts`)

`createEmailSender(config, logger)` sends through SMTP when `SMTP_HOST` is set; `createSmsSender` through Twilio
when the `TWILIO_*` settings are set. Without a provider:

- in development the message is written to the log, so you can read the codes;
- in production nothing is sent and nothing is logged (messages can hold one-time codes): `send` answers
  `503 SMS_UNAVAILABLE` / `EMAIL_UNAVAILABLE`, and the sender's `available` flag is `false`, so a service can
  refuse early (auth-service refuses sign-up by phone before creating the account).

`RecordingNotifier` keeps what would have been sent, for tests.

### Environment (`env.ts`)

`baseEnvSchema` holds the variables every service has; each service extends it in `src/config/env.ts`, and
`parseEnv` stops the start-up with a clear list of what is missing or invalid.

| Variable                      | Default                            | Meaning                                                                               |
| ----------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| `NODE_ENV`                    | `development`                      | `production` turns on the stricter checks of each service                             |
| `PORT`                        | per service                        | HTTP port                                                                             |
| `LOG_LEVEL`                   | `info`                             | `fatal` to `trace`, or `silent`                                                       |
| `DATABASE_URL`                | (required)                         | the service's own PostgreSQL database                                                 |
| `INTERNAL_TOKEN`              | (required, 24+ characters)         | shared secret for `/internal/*` routes                                                |
| `RABBITMQ_URL`                | `amqp://localhost:5672`            | the broker (`amqp://mirona:<password>@rabbitmq:5672` in Docker)                       |
| `AUTH_JWKS_URL`               | (required, except in auth-service) | auth-service's `/.well-known/jwks.json`                                               |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `mirona-auth` / `mirona`           | expected claims of access tokens                                                      |
| `TRUST_PROXY`                 | `1`                                | proxies in front of the service (the gateway), for client IPs in logs and rate limits |

### API documentation (`http/openapi.ts`)

`createServiceApp({ ..., docs })` serves `GET /docs/` (Swagger UI), `/docs/openapi.json` and `/openapi.json`.
The OpenAPI 3 document is built from the app's own routes on first request:

- `validate()` records its Zod schemas: path, query and body parameters with their types and limits;
- `authenticate` / `optionalAuth`, `requireRoles(...)` and `requireInternalToken` record who may call;
- `describeHandler(middleware, { upload: 'file' })` marks a multipart upload (profile media);
- each service only writes a summary per route, in `src/presentation/docs.ts`.

`checkRouteDocs(app, routes)` lists routes without a summary and summaries without a route; each service's
`tests/docs.test.ts` keeps both lists empty, so a new route can't be left undocumented. `apiDocsEnabled(env)`
turns the docs on except in production (`API_DOCS=on` / `off` overrides it).

## Commands

```bash
npm run build -w @mirona/shared       # compile to dist/ (the services use the compiled package)
npm run dev -w @mirona/shared         # recompile on change
npm run test -w @mirona/shared        # its own tests (no database needed)
npm run typecheck -w @mirona/shared
```
