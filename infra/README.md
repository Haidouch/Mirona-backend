# infra

Everything needed to run the platform with Docker: the Compose files, the API gateway, the message broker,
the database set-up and the settings. The service images are built from
[`backend/Dockerfile`](../backend/Dockerfile); the web app's image from the `Dockerfile` of the Mirona-mobile
repository, next to this one.

Three ways to run it, from the repository root:

| Command                                    | Stack                                                                                                     | For                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `npm run docker:up` / `docker:down`        | `docker-compose.yml`: built images (the web app too), only the gateway and two consoles published         | trying the platform as it will run in production |
| `npm run docker:dev` / `docker:dev:down`   | `docker-compose.yml` + `docker-compose.dev.yml`: your source mounted, hot reload, every port on localhost | working on the code                              |
| `npm run docker:infra` + `npm run dev:all` | Postgres, Redis, RabbitMQ, Mailpit and a gateway in Docker; the six services on your machine              | working on the code with little disk or memory   |

Create the settings once before any of them: `node infra/init-env.mjs`.

## Files

```
infra/
├── docker-compose.yml           the whole platform, production-like
├── docker-compose.dev.yml       development layer: source mounted, hot reload, ports on localhost
├── .env.example                 every setting, documented; copied to infra/.env by init-env.mjs
├── init-env.mjs                 creates infra/.env and each service's .env with fresh secrets, and adds new
│                                settings to existing ones
├── nginx/templates/
│   └── default.conf.template    the gateway: the web app and the API (nginx fills ${...} from the environment)
└── postgres/
    └── init-databases.sh        one database and one login per service, and the extensions they need
```

## What runs

| Container                                                                                                     | Image                           | Published                               | Role                                  |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------- | ------------------------------------- |
| `gateway`                                                                                                     | nginx 1.27                      | `8080`                                  | the only public entry point           |
| `web`                                                                                                         | built from Mirona-mobile        | no                                      | the web app (Expo export, nginx)      |
| `auth-service`, `profile-service`, `schedule-service`, `booking-service`, `payment-service`, `search-service` | built from `backend/Dockerfile` | no (dev: `127.0.0.1:5001` to `5006`)    | the six services                      |
| `postgres`                                                                                                    | postgres 16                     | no (dev: `127.0.0.1:5432`)              | six databases, one per service        |
| `redis`                                                                                                       | redis 7                         | no (dev: `127.0.0.1:6379`)              | revoked access tokens (auth-service)  |
| `rabbitmq`                                                                                                    | rabbitmq 4.1 (management)       | `127.0.0.1:15672` (dev also `5672`)     | the events between services           |
| `mailpit`                                                                                                     | axllent/mailpit                 | `127.0.0.1:8025` (dev also SMTP `1025`) | catches every e-mail in development   |
| `shared` (development only)                                                                                   | the development image           | no                                      | recompiles `@mirona/shared` on change |

The services, Postgres, Redis and RabbitMQ are only on the internal `backend` network. Each service waits for
Postgres and RabbitMQ to be healthy, applies its own migrations at start-up (`prisma migrate deploy`), then
starts; auth-service also creates the first admin when `SEED_ADMIN_*` is set and no admin exists. The gateway
starts once every service and the web app report healthy.

## RabbitMQ

The services log in as `mirona` (password `RABBITMQ_PASSWORD`) and declare what they need themselves at
start-up (`backend/shared/src/events/broker.ts`): the topic exchange `mirona.events`, and for each consuming
service a queue `mirona.<service>` bound to the event types it handles, a `mirona.<service>.retry` queue that
hands failed messages back after a delay, and a `mirona.<service>.dlq` dead-letter queue for messages that
failed 5 times. Everything is durable and kept in the `rabbitmqdata` volume.

The console, <http://localhost:15672>, shows the queues; a message in a `.dlq` queue carries the error in its
`x-last-error` header and can be moved back to the main queue once the cause is fixed (Shovel or "Move
messages"). If RabbitMQ stops, services keep answering: events wait in each service's `outbox_events` table and
go out when it is back.

## Quick start

```bash
node infra/init-env.mjs
npm run docker:up
docker compose -f infra/docker-compose.yml --env-file infra/.env ps        # all healthy?
docker compose -f infra/docker-compose.yml --env-file infra/.env logs -f booking-service
```

Then <http://localhost:8080> is the web app, <http://localhost:8080/api/search> answers, <http://localhost:8025>
shows the e-mails (sign-up codes) and <http://localhost:15672> the RabbitMQ queues.

Stop with `npm run docker:down`; add `-- -v` to also delete the data volumes (`pgdata`, `redisdata`,
`rabbitmqdata`).

The `web` image is built from `MOBILE_APP_DIR` (default `../../Mirona-mobile`, relative to `infra/`): `npm ci`
then `expo export --platform web`, served by nginx. It calls the API on its own origin, so it needs no CORS
setting. Docker needs a few GB of free disk for this build.

## Settings (`infra/.env`)

`node infra/init-env.mjs` copies `.env.example` to `.env` and replaces every `<generate>` with a new random
value: the internal token, the RS256 signing key, the MFA encryption key, the Postgres passwords (one per
service), the RabbitMQ password and the first admin's password. It prints no secret and never changes a value
already set: on an existing file it only appends the settings added to the example since (generating their
secrets), so it is safe to run again after an update. It also writes `backend/<service>/.env` for
`npm run dev`, with matching values.

Fill in the providers you want to use:

| Settings                                                 | Without them                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (test keys) | online payment answers `503 PAYMENTS_UNAVAILABLE`                                              |
| `STRIPE_PUBLISHABLE_KEY`                                 | built into the web app; card payment is in the iOS/Android app only, so it may stay empty      |
| `CLOUDINARY_*`                                           | photo and video uploads answer `503 UPLOADS_UNAVAILABLE`                                       |
| `SMTP_*`                                                 | e-mails go to Mailpit                                                                          |
| `TWILIO_*`                                               | development: SMS are written to the logs; production: phone sign-up and SMS codes answer `503` |
| `GOOGLE_CLIENT_ID`                                       | Google sign-in answers `503 GOOGLE_SIGNIN_DISABLED`                                            |
| `GEOCODING_URL`                                          | salon addresses must come with coordinates                                                     |

`NODE_ENV=development` (the default here) lets the platform start without Stripe and Cloudinary.
`NODE_ENV=production` makes each service check its settings at start-up and refuse to run without what it needs
(signing key, MFA key, Redis, SMTP, Stripe, Cloudinary, CORS origins).

Never commit `infra/.env` or the services' `.env` files (they are git-ignored).

## The gateway (`nginx/templates/default.conf.template`)

| Path                                                                               | Goes to                                             | Token check            |
| ---------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------- |
| `/api/auth/...`                                                                    | auth-service `/auth/...`                            | by auth-service itself |
| `/api/profiles...`                                                                 | profile-service                                     | yes                    |
| `/api/schedules...`                                                                | schedule-service                                    | yes                    |
| `/api/bookings...`                                                                 | booking-service                                     | yes                    |
| `/api/payments/webhook`                                                            | payment-service                                     | no (Stripe signs it)   |
| `/api/payments...`                                                                 | payment-service                                     | yes                    |
| `/api/search...`                                                                   | search-service                                      | yes                    |
| `/.well-known/jwks.json`                                                           | auth-service                                        | no                     |
| `/health`                                                                          | the gateway itself                                  | no                     |
| `/docs/`                                                                           | Swagger UI of all six services (the gateway itself) | no                     |
| `/docs/<service>/` (`auth`, `profile`, `schedule`, `booking`, `payment`, `search`) | that service's `/docs/`                             | no                     |
| any other `/api/...`, `/internal/...`, `/metrics`                                  | nothing: JSON 404                                   |                        |
| anything else (`/`, `/booking/123`, ...)                                           | the web app (`WEB_UPSTREAM`)                        | no                     |

- **Token check:** before forwarding, nginx asks auth-service (`auth_request` to `/auth/introspect`) whether
  the bearer token is still good. A revoked token (logout) or a suspended or deleted account is stopped here
  with `401`, even if the token hasn't expired. Requests without a token pass: each service decides what
  anonymous users may see.
- **Rate limits per client IP:** 20 requests/s for the API (with bursts), 5/s for `/api/auth/` (bursts of 10);
  above that, `429 RATE_LIMITED`.
- **Request ids:** every request gets an `X-Request-Id`, passed to the services and returned to the client.
- Bodies up to 6 MB (5 MB media uploads plus the form overhead); `server_tokens off`.
- **The web app** shares the API's origin: no CORS, and the app's `EXPO_PUBLIC_API_URL` is `/`. When it is
  not running, `/` answers a short HTML page saying how to start it. Websockets are passed through, for the
  Expo development server's hot reload behind `gateway-local`.

For HTTPS in production, put a TLS-terminating load balancer or proxy in front of the gateway (or add a
`listen 443 ssl` server with your certificates).

## Postgres (`postgres/init-databases.sh`)

Runs once, when the data volume is created:

- creates, for each service, a login `<service>_svc` (password from `infra/.env`) and a database
  `<service>_db` owned by it, with `CONNECT` revoked from everyone else: a service can't even connect to
  another service's database;
- creates the extensions that need a superuser: `btree_gist` in `schedule_db` (the no-double-booking
  constraint), `unaccent`, `pg_trgm`, `cube` and `earthdistance` in `search_db`.

In the development stack (`GRANT_CREATEDB=1`), the service logins may also create databases and `template1`
carries the extensions, because `prisma migrate dev` creates a temporary "shadow" database. Production logins
don't get that right. The development stack is a separate Compose project (`mirona-dev`) with its own volumes,
so it never shares data with the production-like one.

The script only runs on an empty volume: after changing passwords in `infra/.env`, either change them in
Postgres too (`ALTER ROLE ... PASSWORD ...`) or recreate the volume.

## Development (`docker-compose.dev.yml`)

### Everything in Docker, with hot reload

```bash
npm run docker:dev            # builds the development image once, then starts everything (logs in the terminal)
npm run docker:dev:down       # stop (add `-- -v` to also delete the development data)
```

The development layer changes the six services of `docker-compose.yml`:

- they all run one **development image** (the `dev` stage of `backend/Dockerfile`: every dependency, built for
  Linux), with `backend/` **mounted from your machine**;
- at start each service generates its Prisma client, applies its migrations (auth-service also creates the
  first admin), then runs `tsx watch`: **saving a file restarts that service**. File events don't reach
  containers from Windows or macOS folders, so the watchers poll (`CHOKIDAR_USEPOLLING`);
- a `shared` container runs `tsc --watch` on `@mirona/shared`; when it rewrites `backend/shared/dist`, the
  services restart with the new code;
- each service keeps its Prisma client in a container volume: the one in your folder is built for your
  operating system and stays untouched, so tests and `npm run dev` on your machine keep working;
- each service is published on `127.0.0.1` (5001 to 5006) besides the gateway (8080), as are Postgres (5432),
  Redis (6379), RabbitMQ (5672) and Mailpit's SMTP (1025), so you can call a service directly or open the
  databases with any client (each service's login and password are in `infra/.env`);
- they always run with `NODE_ENV=development`, whatever `infra/.env` says.

After adding a dependency (`npm install`), run `npm run docker:dev` again: `--build` rebuilds the image.

### Only the infrastructure in Docker

No image to build, so it needs little disk and memory:

```bash
npm run docker:infra                     # Postgres, Redis, RabbitMQ, Mailpit and gateway-local (8080)
npm run build:shared && npm run db:deploy
npm run dev:all                          # the six services on your machine, hot reload, one terminal
# in Mirona-mobile: npx expo start --web   the app, served by gateway-local at http://localhost:8080
```

`gateway-local` is the same nginx gateway, pointed at the services on your machine through
`host.docker.internal` (and at the Expo development server, port 8081, for the web app); it has the `local`
profile, so `docker:dev` (which has the real gateway on 8080) never starts it. It listens on `127.0.0.1` only;
`GATEWAY_BIND=0.0.0.0` in `infra/.env` opens it to a phone running Expo Go on the same private network. The services' `.env` files
(written by `init-env.mjs`) point at `127.0.0.1:5432` with their own logins, RabbitMQ on `127.0.0.1:5672`,
Redis on `localhost:6379` and Mailpit's SMTP on `localhost:1025`: the same database as the services of
`docker:dev`, so you can switch between the two (stop `dev:all` and `docker:dev:down` first: same ports).
`127.0.0.1` rather than `localhost` for Postgres: the ports are published on IPv4 only, and on Windows
`localhost` tries IPv6 first, which costs about 2 s per new database connection.

## Images (`backend/Dockerfile`)

One recipe for the six services, chosen with `--build-arg SERVICE=<name>-service` (the build context is the
repository root, because they share the npm workspace). The production image (the default, last stage):

1. installs the workspace dependencies of `@mirona/shared` and the service, compiles both and generates the
   service's Prisma client;
2. installs the production dependencies only;
3. copies the compiled code, the Prisma schema, migrations and client into a small `node:22-alpine` image
   that runs as the unprivileged `node` user, with a health check on `/health`.

```bash
docker build -f backend/Dockerfile --build-arg SERVICE=search-service -t mirona/search-service .
```

The `dev` stage (`--target dev`) is the development image of `docker-compose.dev.yml`: all the workspace's
dependencies and no source code.

`.gitattributes` keeps the files that run inside Linux containers (shell scripts, the nginx template, the
Dockerfile) with LF line endings, even when the repository is checked out on Windows.
