import type { PageQuery } from '@mirona/shared';
import { Prisma } from '../db';
import type { SearchDeps } from './indexer';

export interface SearchQuery {
  q?: string;
  lat?: number;
  lon?: number;
  // kilometres
  radius: number;
  type?: 'barber' | 'salon';
  tags?: string[];
  service?: string;
  city?: string;
  priceMin?: number;
  priceMax?: number;
  minRating?: number;
  openNow?: boolean;
  sort: 'relevance' | 'distance' | 'rating';
}

// "dégradé barb" -> 'degrade:* & barb:*' (prefix match on every word); only letters and digits survive
export function toTsQuery(text: string): string | null {
  const words = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8);
  return words.length ? words.map((word) => `${word}:*`).join(' & ') : null;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

// Every filter is a parameterised fragment: user input never becomes SQL text.
function whereClause(query: SearchQuery, tsQuery: string | null): Prisma.Sql {
  const conditions: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (tsQuery && query.q) {
    // full text, or close enough by trigram similarity (typos: "barbier" ~ "barbir")
    conditions.push(Prisma.sql`(d.search_vector @@ to_tsquery('simple', ${tsQuery})
      OR immutable_unaccent(lower(d.name)) % immutable_unaccent(lower(${query.q})))`);
  }
  if (query.type) conditions.push(Prisma.sql`d.type = ${query.type}`);
  if (query.tags?.length) conditions.push(Prisma.sql`d.tags && ${query.tags}::text[]`);
  if (query.city)
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM unnest(d.cities) c WHERE lower(c) = lower(${query.city}))`,
    );
  if (query.service) {
    conditions.push(Prisma.sql`EXISTS (SELECT 1 FROM unnest(d.service_names) s
      WHERE immutable_unaccent(lower(s)) LIKE '%' || immutable_unaccent(lower(${escapeLike(query.service)})) || '%')`);
  }
  if (query.priceMin !== undefined || query.priceMax !== undefined) {
    // at least one service in the price range
    conditions.push(Prisma.sql`EXISTS (SELECT 1 FROM jsonb_array_elements(d.services) s
      WHERE (s->>'priceAmount')::numeric BETWEEN ${query.priceMin ?? 0} AND ${query.priceMax ?? 1e9})`);
  }
  if (query.minRating !== undefined) conditions.push(Prisma.sql`d.rating_avg >= ${query.minRating}`);
  if (query.lat !== undefined && query.lon !== undefined) {
    const meters = query.radius * 1000;
    conditions.push(Prisma.sql`EXISTS (SELECT 1 FROM search_locations l WHERE l.profile_id = d.profile_id
      AND earth_box(ll_to_earth(${query.lat}, ${query.lon}), ${meters}) @> ll_to_earth(l.lat, l.lon)
      AND earth_distance(ll_to_earth(${query.lat}, ${query.lon}), ll_to_earth(l.lat, l.lon)) <= ${meters})`);
  }
  if (query.openNow) {
    // in each profile's own time zone
    conditions.push(Prisma.sql`EXISTS (SELECT 1 FROM search_hours h WHERE h.profile_id = d.profile_id
      AND h.day_of_week = extract(dow FROM now() AT TIME ZONE d.timezone)
      AND (now() AT TIME ZONE d.timezone)::time BETWEEN h.opens_at AND h.closes_at)`);
  }
  return Prisma.join(conditions, ' AND ');
}

interface Row {
  profile_id: string;
  type: string;
  name: string;
  description: string | null;
  tags: string[];
  services: unknown;
  cities: string[];
  rating_avg: number;
  rating_count: number;
  price_min: number | null;
  price_max: number | null;
  sponsored: boolean;
  distance_m: number | null;
  score: number;
}

export async function search(deps: SearchDeps, query: SearchQuery, page: PageQuery) {
  const tsQuery = query.q ? toTsQuery(query.q) : null;
  const where = whereClause(query, tsQuery);
  const hasPoint = query.lat !== undefined && query.lon !== undefined;

  const distance = hasPoint
    ? Prisma.sql`(SELECT min(earth_distance(ll_to_earth(${query.lat}, ${query.lon}), ll_to_earth(l.lat, l.lon)))
        FROM search_locations l WHERE l.profile_id = d.profile_id)`
    : Prisma.sql`NULL::float8`;
  const textScore =
    tsQuery && query.q
      ? Prisma.sql`(ts_rank(d.search_vector, to_tsquery('simple', ${tsQuery})) * 2
          + similarity(immutable_unaccent(lower(d.name)), immutable_unaccent(lower(${query.q}))))`
      : Prisma.sql`0`;
  // spec 7.7: relevance mixes text match, rating, proximity and recency; sponsored results come first
  const score = Prisma.sql`(${textScore}
      + (d.rating_avg / 5) * 0.5 * least(d.rating_count, 20) / 20.0
      + ${hasPoint ? Prisma.sql`1.0 / (1 + coalesce(${distance}, 1e9) / 1000.0)` : Prisma.sql`0`}
      + 0.1 * exp(-extract(epoch FROM now() - d.indexed_at) / (30 * 86400.0)))`;
  const order =
    query.sort === 'distance' && hasPoint
      ? Prisma.sql`distance_m ASC NULLS LAST, d.name ASC`
      : query.sort === 'rating'
        ? Prisma.sql`d.rating_avg DESC, d.rating_count DESC, d.name ASC`
        : Prisma.sql`d.sponsored DESC, score DESC, d.name ASC`;

  const [rows, countRows, facets] = await Promise.all([
    deps.db.$queryRaw<Row[]>`
      SELECT d.profile_id, d.type, d.name, d.description, d.tags, d.services, d.cities, d.rating_avg, d.rating_count,
             d.price_min, d.price_max, d.sponsored, ${distance} AS distance_m, ${score} AS score
      FROM search_documents d
      WHERE ${where}
      ORDER BY ${order}
      LIMIT ${page.size} OFFSET ${(page.page - 1) * page.size}`,
    deps.db.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS total FROM search_documents d WHERE ${where}`,
    facetsFor(deps, where),
  ]);

  return {
    results: rows.map((row) => ({
      profileId: row.profile_id,
      type: row.type,
      name: row.name,
      description: row.description,
      tags: row.tags,
      services: row.services,
      cities: row.cities,
      rating: { avg: Number(row.rating_avg), count: row.rating_count },
      priceMin: row.price_min,
      priceMax: row.price_max,
      sponsored: row.sponsored,
      distanceKm: row.distance_m === null ? null : Math.round(Number(row.distance_m) / 100) / 10,
    })),
    total: Number(countRows[0]?.total ?? 0),
    facets,
  };
}

// spec 7.3: counts by type, tag and price bucket over the whole result set
async function facetsFor(deps: SearchDeps, where: Prisma.Sql) {
  const [types, tags, prices] = await Promise.all([
    deps.db.$queryRaw<{ value: string; count: bigint }[]>`
      SELECT d.type AS value, count(*) AS count FROM search_documents d WHERE ${where} GROUP BY d.type ORDER BY count DESC`,
    deps.db.$queryRaw<{ value: string; count: bigint }[]>`
      SELECT tag AS value, count(*) AS count FROM search_documents d, unnest(d.tags) tag WHERE ${where}
      GROUP BY tag ORDER BY count DESC, tag ASC LIMIT 15`,
    deps.db.$queryRaw<{ value: string; count: bigint }[]>`
      SELECT CASE WHEN d.price_min < 50 THEN '0-50' WHEN d.price_min < 100 THEN '50-100'
                  WHEN d.price_min < 200 THEN '100-200' ELSE '200+' END AS value, count(*) AS count
      FROM search_documents d WHERE ${where} AND d.price_min IS NOT NULL GROUP BY 1 ORDER BY min(d.price_min)`,
  ]);
  const toCounts = (rows: { value: string; count: bigint }[]) =>
    rows.map((row) => ({ value: row.value, count: Number(row.count) }));
  return { types: toCounts(types), tags: toCounts(tags), priceFrom: toCounts(prices) };
}

// spec 7.3: suggestions while typing, from names, tags and service names
export async function autocomplete(deps: SearchDeps, text: string, limit: number) {
  const prefix = `${escapeLike(text)}%`;
  const [names, tags, services] = await Promise.all([
    deps.db.$queryRaw<{ profile_id: string; name: string; type: string }[]>`
      SELECT profile_id, name, type FROM search_documents
      WHERE immutable_unaccent(lower(name)) LIKE immutable_unaccent(lower(${prefix}))
         OR immutable_unaccent(lower(name)) % immutable_unaccent(lower(${text}))
      ORDER BY similarity(immutable_unaccent(lower(name)), immutable_unaccent(lower(${text}))) DESC, name ASC
      LIMIT ${limit}`,
    deps.db.$queryRaw<{ value: string }[]>`
      SELECT DISTINCT tag AS value FROM search_documents, unnest(tags) tag
      WHERE immutable_unaccent(lower(tag)) LIKE immutable_unaccent(lower(${prefix})) ORDER BY 1 LIMIT ${limit}`,
    deps.db.$queryRaw<{ value: string }[]>`
      SELECT DISTINCT s AS value FROM search_documents, unnest(service_names) s
      WHERE immutable_unaccent(lower(s)) LIKE immutable_unaccent(lower(${prefix})) ORDER BY 1 LIMIT ${limit}`,
  ]);
  return {
    profiles: names.map((row) => ({ profileId: row.profile_id, name: row.name, type: row.type })),
    tags: tags.map((row) => row.value),
    services: services.map((row) => row.value),
  };
}
