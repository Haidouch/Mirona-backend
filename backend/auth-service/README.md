# auth-service

Identity and sessions for the whole platform (spec 3): who you are, how you prove it, and what you may do.
It is the only service that knows passwords and the only one that signs access tokens; every other service
just checks the tokens it issues.

**Port** 5005 · **Database** `auth_db` · **Also uses** Redis (revoked tokens), SMTP, Twilio, Google

## What it does

- **Sign-up** by e-mail and password, or by phone only (no password: you sign in with a code). The account is
  verified with a 6-digit code sent by e-mail or SMS. Self sign-up can choose the `client`, `barber` or
  `salon` role, never `admin`.
- **Sign-in** with a password, with a one-time code (e-mail or SMS), or with Google (an ID token from the app;
  the account is created or linked on first use).
- **Tokens:** a 15-minute RS256 access token and a 30-day refresh token. Each refresh hands out a new refresh
  token; reusing an old one is treated as theft and closes the whole session family.
- **Logout** of one session or of all of them; the access token is blacklisted until it expires.
- **Passwords:** reset by an e-mail link (30 minutes) or by an SMS code, change while signed in; a policy on
  length; bcrypt hashes.
- **MFA (optional):** TOTP (authenticator app). Once enabled, a correct password returns an MFA challenge that
  must be completed with a code.
- **Brute-force protection:** 5 failed sign-ins within 15 minutes lock the account for 15 minutes; codes allow
  5 attempts, 5 sends an hour and one a minute; rate limits per IP on sign-in, sign-up and codes.
- **Login audit:** every attempt is recorded with IP, user agent and result (spec 3.3 #10).
- **Gateway checks:** introspection endpoints say whether a token is still good (not expired, not revoked,
  account neither suspended nor deleted).
- **Administration:** list, create, suspend, reactivate and delete users; read a user's login history.
- **GDPR:** deleting an account erases the personal data and tells the other services (`UserDeleted`).

## Folder structure

```
src/
├── domain/identity.ts        policies: roles allowed at sign-up, lockout and code limits, phone and e-mail
│                             normalization (06... -> +2126...), password policy, who may sign in
├── application/
│   ├── deps.ts               what the use cases need (database, signer, senders, events, ...)
│   ├── otp.ts                issue and check one-time codes (only their hash is stored)
│   ├── sessions.ts           sign-in (password, code, Google, MFA), refresh with reuse detection, logout,
│   │                         introspection
│   ├── accounts.ts           sign-up, verification, password reset and change, MFA set-up, account deletion
│   └── admin.ts              user management and login history
├── infrastructure/
│   ├── signer.ts             RS256 key, JWKS, access tokens and MFA challenges
│   ├── blacklist.ts          revoked access tokens: Redis, or in memory without REDIS_URL (development)
│   ├── crypto.ts             hashing, random tokens and codes, AES-256-GCM box for MFA secrets
│   ├── google.ts             Google ID token verification
│   └── templates.ts          the e-mails and SMS texts (French)
├── presentation/
│   ├── schemas.ts            Zod schemas of every request
│   └── routes.ts             the routes below and their rate limits
├── seed.ts                   creates the first admin (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD), once
└── config/env.ts, container.ts, app.ts, server.ts, db.ts
tests/                        accounts, sessions and admin flows against a real database
```

## Data (`prisma/schema.prisma`)

| Table             | Holds                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`           | e-mail, phone, name, password hash, roles, status (`pending_verification`, `active`, `suspended`, `deleted`), verification dates, Google id, encrypted MFA secret, lockout counters |
| `refresh_tokens`  | hash of each refresh token, its session family, rotation and revocation                                                                                                             |
| `otps`            | one-time codes (hash only), channel, purpose, attempts, expiry                                                                                                                      |
| `password_resets` | hash of each reset link token, expiry, use                                                                                                                                          |
| `login_audits`    | every sign-in attempt: user, identifier, IP, user agent, method, success, reason                                                                                                    |

## Endpoints

Through the gateway these are under `/api/auth/...` (for example `POST /api/auth/login`).

| Method and path                                 | Who       | What                                                                                                      |
| ----------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------- |
| `POST /auth/register`                           | anyone    | sign up: `{ name, email?, phone?, password?, role? }`; sends a verification code                          |
| `POST /auth/otp/send`                           | anyone    | send a code: `{ purpose: login \| verify_email \| verify_phone \| reset_password, identifier }`           |
| `POST /auth/otp/verify`                         | anyone    | check a code; for `login` it returns the tokens                                                           |
| `POST /auth/login`                              | anyone    | `{ identifier, password }` → tokens, or `{ mfaRequired, mfaToken }`                                       |
| `POST /auth/mfa/verify`                         | anyone    | `{ mfaToken, code }` → tokens                                                                             |
| `POST /auth/google`                             | anyone    | `{ idToken, role? }` → tokens                                                                             |
| `POST /auth/refresh`                            | anyone    | `{ refreshToken }` → a new pair                                                                           |
| `POST /auth/logout`                             | anyone    | revokes the refresh token and blacklists the access token sent                                            |
| `POST /auth/logout-all`                         | signed in | closes every session of the user                                                                          |
| `POST /auth/password/forgot`                    | anyone    | e-mails a reset link (same answer whether the account exists or not)                                      |
| `POST /auth/password/reset`                     | anyone    | `{ token, newPassword }` or `{ phone, code, newPassword }`; closes every session                          |
| `POST /auth/password/change`                    | signed in | `{ currentPassword?, newPassword }` (`currentPassword` unless the account has none, e.g. Google or phone) |
| `GET /auth/me`, `DELETE /auth/me`               | signed in | the current user; delete the account (GDPR)                                                               |
| `POST /auth/mfa/setup`, `/enable`, `/disable`   | signed in | TOTP secret and `otpauth://` URL, then turn it on or off with a code                                      |
| `GET /auth/introspect`                          | gateway   | `204` with `X-User-Id` / `X-User-Roles`, or `401`; no token at all is `204` (anonymous)                   |
| `GET /auth/users`, `POST /auth/users`           | admin     | list (filters, pages) and create users, admins included                                                   |
| `GET /auth/users/:id`, `DELETE /auth/users/:id` | admin     | one user; erase an account                                                                                |
| `PATCH /auth/users/:id/status`                  | admin     | suspend or reactivate, with a reason                                                                      |
| `GET /auth/users/:id/logins`                    | admin     | login history                                                                                             |
| `GET /.well-known/jwks.json`                    | everyone  | the public keys that verify access tokens                                                                 |
| `POST /internal/introspect`                     | services  | `{ token }` → `{ active, userId, roles, tokenId, expiresAt }`                                             |
| `GET /internal/users?ids=`                      | services  | names, e-mails and phones (booking reminders, profile owners)                                             |

## Events

| Publishes                           | When                                     |
| ----------------------------------- | ---------------------------------------- |
| `UserCreated`                       | sign-up, Google sign-up, admin creation  |
| `UserVerified`                      | e-mail or phone verified                 |
| `UserSuspended` / `UserReactivated` | an admin changes the status              |
| `UserDeleted`                       | account deleted by its owner or an admin |

It consumes no events. Events are written to the `outbox_events` table in the transaction of the change, then published to RabbitMQ by
the outbox relay started in `server.ts` (see [the shared package](../shared/README.md#events-events)).

## Settings

Besides the [common variables](../shared/README.md#environment-envts) (`AUTH_JWKS_URL` is not used here):

| Variable                                                        | Default                              | Meaning                                                                                   |
| --------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `PORT`                                                          | `5005`                               |                                                                                           |
| `JWT_PRIVATE_KEY`                                               | generated at start-up in development | PKCS#8 PEM (newlines may be written `\n`); **required in production**                     |
| `JWT_KEY_ID`                                                    | `mirona-1`                           | `kid` of the key, to rotate keys                                                          |
| `ACCESS_TOKEN_TTL_SECONDS`                                      | `900`                                | access token lifetime                                                                     |
| `REFRESH_TOKEN_TTL_DAYS`                                        | `30`                                 | refresh token lifetime                                                                    |
| `BCRYPT_ROUNDS`                                                 | `12`                                 | password hashing cost                                                                     |
| `PASSWORD_MIN_LENGTH`                                           | `8`                                  |                                                                                           |
| `OTP_TTL_MINUTES`                                               | `5`                                  | code lifetime (2 to 10)                                                                   |
| `MFA_ENCRYPTION_KEY`                                            | development key                      | 32 bytes, base64; **required in production**                                              |
| `REDIS_URL`                                                     | in-memory blacklist                  | **required in production** (shared by every replica)                                      |
| `APP_NAME`, `APP_URL`                                           | `Mirona`, `http://localhost:8080`    | used in e-mails; `APP_URL` (the web app) builds reset links                               |
| `CORS_ORIGINS`                                                  |                                      | front ends allowed; **required in production**                                            |
| `GOOGLE_CLIENT_ID`                                              |                                      | Google sign-in is off without it (`503 GOOGLE_SIGNIN_DISABLED`)                           |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` |                                      | e-mail; **required in production**                                                        |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`        |                                      | SMS; without them, in production, sign-up and codes by phone answer `503 SMS_UNAVAILABLE` |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME`    |                                      | first admin, read by `seed.ts` only                                                       |

## Commands

```bash
npm run dev -w @mirona/auth-service       # hot reload, reads backend/auth-service/.env
npm run seed -w @mirona/auth-service      # first admin
npm run test -w @mirona/auth-service      # needs the test Postgres (see the root README)
npm run db:migrate -w @mirona/auth-service -- --name <change>
```
