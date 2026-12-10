# e2e

End-to-end test of the whole platform (spec 9.3 and the scenario of annex 10.1), through the API gateway, as a
mobile or web app would use it. Nothing is faked: real services, real databases, real events; e-mails are
read from Mailpit.

`booking-flow.e2e.test.ts` walks through:

1. a barber signs up (code read from Mailpit), creates a profile, a service, a location and working hours;
2. the profile becomes findable through search-service (`ProfileUpdated` delivered);
3. a client signs up, asks for free slots and books one, paying at the salon;
4. the same request again (same `Idempotency-Key`) returns the same booking; another client gets `409` for
   that time;
5. profile-service counted the booking (`BookingCreated` delivered);
6. an online booking: with Stripe keys it returns a `clientSecret`, without them `503 PAYMENTS_UNAVAILABLE` and
   the slot stays free;
7. the barber sees the booking in the agenda; the client cancels and the time is free again;
8. after logout, the same access token is refused by the gateway at once;
9. the client deletes the account: their upcoming booking is cancelled and its slot freed (`UserDeleted`).

It also checks that `/internal/*` is not reachable through the gateway.

## Running it

Start the platform (see [infra/README.md](../../infra/README.md)), then from the repository root:

```bash
npm run test:e2e
# or against another stack:
E2E_BASE_URL=http://localhost:8080 MAILPIT_URL=http://localhost:8025 npm run test:e2e
```

It creates new users with random e-mails on each run, so it can run again on the same stack. Run it against a
development or staging stack only, never production.
