# schedule-service

Barbers' availability (spec 5): when they work, when they don't, which slots are free, and the reservations
that make sure **a slot is never given to two clients**, even when two of them click at the same moment.

**Port** 5003 · **Database** `schedule_db` (with the `btree_gist` extension)

## What it does

- **Working hours** per barber and day of the week, several intervals a day if needed (for example
  09:00–13:00 and 14:00–19:00), optionally tied to one of the barber's locations; each barber has a time zone
  (`Africa/Casablanca` by default) and a slot step (15 minutes by default).
- **Exceptions:** whole days off (holidays, leave) or a time range (an appointment, a break). Their reason is
  private: the public only sees the times.
- **Available slots** for a date and a service (or a duration): the working hours of that day, minus the
  exceptions, the slots already held or booked and the past. Times are computed in the barber's time zone,
  so Morocco's changes of time (UTC+1, UTC+0 during Ramadan) are handled.
- **Next available slot** within the next 14 days.
- **Locks (for booking-service):** while a client pays, the slot is held for 10 minutes (up to 30). The hold
  then becomes a booking, or is released (cancellation) or expires. A series of slots (recurring booking)
  is held all together or not at all.
- **Who manages a schedule:** the barber, the owner of a salon the barber works in, or an admin.

### How double booking is prevented

The database refuses it. Reservations carry an exclusion constraint:

```sql
EXCLUDE USING gist (barber_id WITH =, tstzrange(starts_at, ends_at) WITH &&)
  WHERE (status IN ('locked', 'booked'))
```

Two active reservations of the same barber can't overlap, whatever the number of requests or replicas. A
conflicting lock fails with `409 SLOT_UNAVAILABLE`, which booking-service passes on to the client. Expired or
released reservations stay as history and no longer block anything. A background sweep marks expired holds
every 30 seconds; until then, an expired hold is already ignored when slots are computed and when booking.

## Folder structure

```
src/
├── domain/slots.ts           pure slot arithmetic: working intervals of a day in a time zone, free slots,
│                             "does this fit the working hours", day boundaries, time zone validation
├── application/schedules.ts  hours, exceptions, availability, next available slot, locks (lock, lock a
│                             series, book, release) and the sweep of expired locks
├── presentation/routes.ts    public routes, internal lock routes, Zod schemas
└── config/env.ts, container.ts, app.ts, server.ts (runs the sweep), db.ts
tests/
├── slots.test.ts             the slot arithmetic, time zones included
└── schedule.test.ts          the API: hours, exceptions, concurrent locks, expiry, permissions
```

## Data (`prisma/schema.prisma`)

| Table                 | Holds                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `schedules`           | one per barber: time zone, slot step                                                            |
| `working_hours`       | day of the week, start, end, location                                                           |
| `schedule_exceptions` | unavailable periods (start, end, reason)                                                        |
| `reservations`        | barber, start, end, status (`locked`, `booked`, `released`, `expired`), booking id, hold expiry |

## Endpoints

Through the gateway these are under `/api/schedules...`.

| Method and path                                                                   | Who                             | What                                                                                                 |
| --------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /schedules/:barberId/hours`                                                  | anyone                          | working hours, time zone and slot step                                                               |
| `PUT /schedules/:barberId/hours`                                                  | barber, salon owner, admin      | replace them `{ timezone?, slotStepMins?, hours: [{ dayOfWeek, startTime, endTime, locationId? }] }` |
| `GET /schedules/:barberId/exceptions`                                             | anyone (reasons: managers only) | upcoming unavailable periods                                                                         |
| `POST /schedules/:barberId/exceptions`                                            | barber, salon owner, admin      | `{ startDate, endDate? }` (whole days) or `{ startsAt, endsAt }`, with a `reason`                    |
| `DELETE /schedules/:barberId/exceptions/:exceptionId`                             | barber, salon owner, admin      | remove one                                                                                           |
| `GET /schedules/:barberId/available?date=YYYY-MM-DD&serviceId=` (or `&duration=`) | anyone                          | free slots of that day                                                                               |
| `GET /schedules/:barberId/next-available?duration=`                               | anyone                          | the first free slot in the next 14 days                                                              |
| `POST /internal/slots/lock`                                                       | booking-service                 | hold a slot `{ barberId, startsAt, durationMins, bookingId?, ttlMs? }`                               |
| `POST /internal/slots/lock-series`                                                | booking-service                 | hold several start times at once, all or nothing                                                     |
| `POST /internal/slots/:lockId/book`                                               | booking-service                 | the hold becomes a booking (`410 LOCK_EXPIRED` if too late)                                          |
| `POST /internal/slots/:lockId/release`                                            | booking-service                 | free a hold the booking never recorded (cancellations go through `SlotReleaseRequested`)             |

## Events

Publishes `SlotLocked`, `SlotBooked` and `SlotReleased`; nobody consumes them yet.

| Consumes               | Effect                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `SlotReleaseRequested` | frees the hold of a cancelled, moved or failed booking (a booking saga command); asking twice is harmless |

Events are written to the `outbox_events` table in the transaction of the change, then published to RabbitMQ by
the outbox relay started in `server.ts` (see [the shared package](../shared/README.md#events-events)). Its queue is `mirona.schedule`.

## Settings

Besides the [common variables](../shared/README.md#environment-envts):

| Variable              | Default            | Meaning                                        |
| --------------------- | ------------------ | ---------------------------------------------- |
| `PORT`                | `5003`             |                                                |
| `CORS_ORIGINS`        |                    | front ends allowed; **required in production** |
| `PROFILE_SERVICE_URL` | (required)         | who manages a barber, and service durations    |
| `LOCK_TTL_MS`         | `600000` (10 min)  | default hold duration                          |
| `MAX_LOCK_TTL_MS`     | `1800000` (30 min) | longest hold a caller may ask for              |
| `SWEEP_INTERVAL_MS`   | `30000`            | how often expired holds are marked             |

## Commands

```bash
npm run dev -w @mirona/schedule-service
npm run test -w @mirona/schedule-service
npm run db:migrate -w @mirona/schedule-service -- --name <change>
```
