# search-service

Finding a barber or a salon (spec 7): by name or keywords, near a place, with filters, sorted by relevance,
distance or rating, with facets and suggestions while typing. It keeps its own read-only copy of the public
profiles, fed by profile-service's events, so searching never loads profile-service.

**Port** 5004 · **Database** `search_db` (PostgreSQL full-text search with the `unaccent`, `pg_trgm`, `cube`
and `earthdistance` extensions)

## What it does

- **Text search** over names (weighted most), tags and service names, then descriptions. Accents and case
  are ignored ("degrade" finds "Dégradé"), every word matches as a prefix ("prest" finds "Prestige"), and a
  name with a typo is still found through trigram similarity.
- **Filters:** type (`barber` / `salon`), tags (any of them), city, a service name, a price range (at least one
  service in it), a minimum rating, open now (in each profile's own time zone), and a radius around a point.
- **Sorting** (spec 7.7):
  - `relevance` (default): sponsored profiles first, then a score made of the text match, the rating (weighed
    by how many reviews back it), the proximity when a point is given, and a small bonus for recently
    updated profiles;
  - `distance`: nearest first (needs `lat` and `lon`);
  - `rating`: best rated first.
- **Facets** (spec 7.3), over the whole result set: counts by type, by tag (top 15) and by starting price
  (`0-50`, `50-100`, `100-200`, `200+`).
- **Autocomplete:** profile names, tags and service names matching what is typed.
- **Index maintenance:** `ProfileUpdated` replaces a profile's document (or removes it when the profile is no
  longer public), `ProfileDeleted` removes it. An admin can rebuild everything from profile-service.

All user input reaches SQL as parameters, never as SQL text.

## Folder structure

```
src/
├── application/
│   ├── indexer.ts            write side: index or remove a document (with its locations and hours, and the
│   │                         weighted tsvector), and the full reindex from profile-service
│   ├── consumers.ts          ProfileUpdated / ProfileDeleted, received from RabbitMQ
│   └── query.ts              read side: search with filters, ranking and facets, and autocomplete
├── presentation/routes.ts    routes, Zod schemas
└── config/env.ts, container.ts, app.ts, server.ts, db.ts
tests/search.test.ts          the spec 7.8 criteria and the rest, against a real database
```

## Data (`prisma/schema.prisma`)

| Table              | Holds                                                                                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_documents` | one row per public profile: type, name, description, tags, service names, services (JSON with prices and durations), cities, rating, price range, time zone, sponsored, `search_vector` (tsvector), indexing date |
| `search_locations` | the profile's points (latitude, longitude, city)                                                                                                                                                                  |
| `search_hours`     | opening hours per day, for "open now"                                                                                                                                                                             |

Indexes: GIN on the tsvector and on the tags, a trigram GIN index on the unaccented lower-case name, and a GiST
index on `ll_to_earth(lat, lon)` for radius queries. The trigram and earth indexes are expression indexes,
which Prisma can't describe: they live in the migration SQL only. The others are also declared in
`schema.prisma` so that `prisma migrate dev` keeps them.

## Endpoints

Through the gateway these are under `/api/search...`.

| Method and path                      | Who    | What                                                                                                                                                                                                                                                          |
| ------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /search`                        | anyone | `q`, `type`, `tags` (comma-separated), `city`, `service`, `priceMin`, `priceMax`, `minRating`, `openNow=true`, `lat` + `lon` + `radius` (km, 10 by default, up to 200), `sort` (`relevance`, `distance`, `rating`), `page`, `size` → `{ data, meta, facets }` |
| `GET /search/autocomplete?q=&limit=` | anyone | `{ profiles: [{ profileId, name, type }], tags, services }`                                                                                                                                                                                                   |
| `POST /search/reindex`               | admin  | rebuild the index from profile-service → `{ indexed, removed }`                                                                                                                                                                                               |

Each result has the profile id, type, name, description, tags, services, cities, rating
(`{ avg, count }`), price range, sponsored flag and, when a point is given, `distanceKm`.

## Events

| Consumes         | Effect                                                      |
| ---------------- | ----------------------------------------------------------- |
| `ProfileUpdated` | indexes the document, or removes it when `visible` is false |
| `ProfileDeleted` | removes the document                                        |

It publishes no events. Its queue is `mirona.search`. A document keeps the date of the profile state it was
built from (`source_version`): an older `ProfileUpdated` arriving late (after a retry) is ignored, and indexing
twice is harmless.

## Settings

Besides the [common variables](../shared/README.md#environment-envts):

| Variable              | Default    | Meaning                                        |
| --------------------- | ---------- | ---------------------------------------------- |
| `PORT`                | `5004`     |                                                |
| `CORS_ORIGINS`        |            | front ends allowed; **required in production** |
| `PROFILE_SERVICE_URL` | (required) | source of the full reindex                     |

## Later

The API doesn't depend on PostgreSQL: if the catalogue outgrows it, the same routes can be served from
OpenSearch or Elasticsearch, fed by the same events.

## Commands

```bash
npm run dev -w @mirona/search-service
npm run test -w @mirona/search-service
npm run db:migrate -w @mirona/search-service -- --name <change>
```
