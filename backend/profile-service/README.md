# profile-service

The catalogue of the platform (spec 4): barber and salon profiles with their services and prices, addresses,
opening hours, photos and videos, the barbers who work in a salon, client reviews, and the clients' own profile
and favourites. It is the source of truth for "what is offered, where and by whom".

**Port** 5002 · **Database** `profile_db` · **Also uses** Cloudinary (media), a geocoder (optional)

## What it does

- **Profiles** of two types, `barber` and `salon`, owned by a user with the matching role (one barber profile
  per user). An admin can create one for someone else. A profile has a description, contact links, tags,
  certifications, a visibility (`public` / `private`), a time zone, and its booking rules: manual
  confirmation of requests, and the refund policy (full refund up to 24 h before by default, 50 % up to 2 h).
- **Services and prices:** category, name, duration and price (positive, 2 decimals, ISO currency, MAD by
  default) (spec 4.7).
- **Locations** with coordinates; an address without coordinates is geocoded when `GEOCODING_URL` is set.
- **Opening hours** shown on the profile (the bookable hours live in schedule-service).
- **Media:** JPEG, PNG, WebP images and MP4 videos up to 5 MB, stored on Cloudinary.
- **Salon members:** a salon invites a barber, the barber accepts; either side can end it. A salon booking can
  then be made with any of its barbers.
- **Reviews:** one per completed booking, by the client who had it, rating 1 to 5 and a comment. The profile's
  average and count are recomputed from visible reviews; admins can hide a review.
- **Clients:** a client profile (created on sign-up) with preferences and favourite barbers and salons.
- **Discovery:** list and filter profiles by type, text, tags, city and distance (the richer search is
  search-service).
- **Moderation:** admins suspend or restore a profile; suspended, deleted or private profiles are not shown to
  the public.
- **Keeps search up to date:** every change to what the public sees publishes `ProfileUpdated` with the full
  search document.

## Folder structure

```
src/
├── domain/profile.ts         who may see and manage a profile, which role may own which type, and the views
│                             (public profile, service, search document)
├── application/
│   ├── deps.ts               what the use cases need
│   ├── profiles.ts           create, read, update, delete, moderate, list (distance with the haversine
│                             formula), the internal views, and withProfileEvent: a change and its
│                             ProfileUpdated / ProfileDeleted in one transaction
│   ├── catalog.ts            services, locations, opening hours, media
│   ├── community.ts          salon members, reviews, client profiles, favourites
│   └── consumers.ts          the handlers of the events it receives from RabbitMQ
├── infrastructure/
│   ├── media.ts              Cloudinary upload and delete (503 UPLOADS_UNAVAILABLE when not configured)
│   └── geocoder.ts           Nominatim-compatible geocoding, or none
├── presentation/
│   ├── schemas.ts            Zod schemas of every request
│   └── routes.ts             public and internal routes; uploads through multer (memory, 5 MB)
└── config/env.ts, container.ts, app.ts, server.ts, db.ts
tests/                        profiles, catalogue, members, reviews, events and the outbox, against a real
                              database
```

## Data (`prisma/schema.prisma`)

| Table                | Holds                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles`           | type, owner, name, description, contacts, tags, certifications, visibility, status, sponsored, time zone, booking rules, rating average and count, booking count |
| `locations`          | address, city, latitude, longitude                                                                                                                               |
| `service_offerings`  | category, name, duration, price, currency, active                                                                                                                |
| `media`              | URL and Cloudinary id, type (image or video), caption                                                                                                            |
| `business_hours`     | opening hours per day of the week                                                                                                                                |
| `memberships`        | salon ↔ barber, `invited` or `active`                                                                                                                            |
| `reviews`            | booking, author (anonymized on account deletion), rating, comment, hidden                                                                                        |
| `completed_bookings` | finished visits that may be reviewed (from `BookingCompleted`)                                                                                                   |
| `client_profiles`    | the client's preferences and favourites                                                                                                                          |
| `processed_events`   | ids of events already applied, written in the transaction of their effect (idempotency)                                                                          |
| `outbox_events`      | events to publish, written with the change they describe; deleted 3 days after publication                                                                       |

## Endpoints

Through the gateway these are under `/api/profiles...`.

| Method and path                                                                       | Who                               | What                                                                                                       |
| ------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /profiles`                                                                       | anyone                            | list: `type`, `q`, `tags`, `city`, `lat` + `lon` + `radiusKm`, `mine=true` (your own, even private), pages |
| `POST /profiles`                                                                      | barber, salon, admin              | create a profile                                                                                           |
| `GET /profiles/:id`                                                                   | anyone (private: owner and admin) | the profile with services, locations, hours, media, members                                                |
| `PATCH /profiles/:id`, `DELETE /profiles/:id`                                         | owner, admin                      | update; delete                                                                                             |
| `PATCH /profiles/:id/moderation`                                                      | admin                             | suspend or restore, sponsor                                                                                |
| `GET /profiles/:id/services`, `POST ...`                                              | anyone; owner                     | list; add a service                                                                                        |
| `PATCH /profiles/:id/services/:serviceId`, `DELETE ...`                               | owner                             | change or remove a service                                                                                 |
| `POST /profiles/:id/locations`, `DELETE /profiles/:id/locations/:locationId`          | owner                             | addresses                                                                                                  |
| `PUT /profiles/:id/hours`                                                             | owner                             | replace the opening hours                                                                                  |
| `POST /profiles/:id/media` (multipart `file`, `caption`), `DELETE .../media/:mediaId` | owner                             | photos and videos                                                                                          |
| `POST /profiles/:id/members`                                                          | salon owner                       | invite a barber `{ barberId }`                                                                             |
| `POST /profiles/:id/members/:barberId/accept`                                         | the barber                        | accept an invitation                                                                                       |
| `DELETE /profiles/:id/members/:barberId`                                              | salon owner or the barber         | end the membership                                                                                         |
| `GET /profiles/me/invitations`                                                        | barber                            | pending invitations                                                                                        |
| `GET /profiles/:id/reviews`, `POST ...`                                               | anyone; client                    | read reviews; review a completed booking `{ bookingId, rating, comment }`                                  |
| `PATCH /profiles/reviews/:id/visibility`                                              | admin                             | hide or show a review                                                                                      |
| `GET /profiles/me/client`, `PATCH ...`                                                | signed in                         | the client profile                                                                                         |
| `PUT /profiles/me/favorites/:id`, `DELETE ...`                                        | signed in                         | add or remove a favourite                                                                                  |
| `GET /internal/services/:id`                                                          | services                          | a service with its profile's booking rules and the salon's barbers                                         |
| `GET /internal/profiles/:id`                                                          | services                          | owner, type, status and the salons a barber belongs to                                                     |
| `GET /internal/search-documents`                                                      | search-service                    | every profile as a search document, by pages (reindex)                                                     |

## Events

| Publishes        | When                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProfileUpdated` | anything the public sees changes (profile, services, locations, hours, rating, status); carries the whole search document, with `visible: false` when it must leave the results |
| `ProfileDeleted` | a profile is deleted                                                                                                                                                            |
| `ReviewAdded`    | a client reviews a booking                                                                                                                                                      |

| Consumes                              | Effect                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `UserCreated`                         | creates the client profile of a new client                                     |
| `UserSuspended` / `UserReactivated`   | suspends / restores the user's profiles                                        |
| `UserDeleted`                         | deletes the user's profiles and client profile; their reviews stay, anonymized |
| `BookingCreated` / `BookingCancelled` | booking count of the barber and the salon (once per event)                     |
| `BookingCompleted`                    | the booking may now be reviewed                                                |

Events are written to the `outbox_events` table in the transaction of the change, then published to RabbitMQ by
the outbox relay started in `server.ts` (see [the shared package](../shared/README.md#events-events)). Its queue is `mirona.profile`; each handler records the event id in the same transaction as its effect, so a redelivered event changes nothing.

## Settings

Besides the [common variables](../shared/README.md#environment-envts):

| Variable                                                               | Default    | Meaning                                                                     |
| ---------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------- |
| `PORT`                                                                 | `5002`     |                                                                             |
| `CORS_ORIGINS`                                                         |            | front ends allowed                                                          |
| `AUTH_SERVICE_URL`                                                     | (required) | checks the owner when an admin creates a profile                            |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |            | media storage; **required in production** (uploads answer 503 without them) |
| `CLOUDINARY_FOLDER`                                                    | `mirona`   | folder of the uploads                                                       |
| `GEOCODING_URL`                                                        |            | Nominatim-compatible API; without it, locations need coordinates            |

## Commands

```bash
npm run dev -w @mirona/profile-service
npm run test -w @mirona/profile-service
npm run db:migrate -w @mirona/profile-service -- --name <change>
```
