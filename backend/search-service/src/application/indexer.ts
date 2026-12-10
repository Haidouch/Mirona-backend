import type { Logger, SearchDocument, ServiceClient } from '@mirona/shared';
import type { PrismaClient } from '../db';

export interface SearchDeps {
  db: PrismaClient;
  logger: Logger;
  // profile-service, for a full reindex
  profiles: ServiceClient;
}

const timeOf = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

// Puts one profile in the index (or takes it out when it's no longer public). `version` is when profile-service
// produced this state: events can arrive out of order after a retry, and an older state never replaces a newer
// one. Returns false when it was older and ignored.
export async function indexDocument(deps: SearchDeps, doc: SearchDocument, version: Date): Promise<boolean> {
  const prices = doc.services.map((service) => service.priceAmount);
  const fields = {
    type: doc.type,
    name: doc.name,
    description: doc.description,
    tags: doc.tags,
    serviceNames: doc.services.map((service) => service.name),
    services: doc.services,
    cities: [...new Set(doc.locations.map((l) => l.city).filter((c): c is string => Boolean(c)))],
    ratingAvg: doc.rating.avg,
    ratingCount: doc.rating.count,
    priceMin: prices.length ? Math.min(...prices) : null,
    priceMax: prices.length ? Math.max(...prices) : null,
    timezone: doc.timezone,
    sponsored: doc.sponsored,
    indexedAt: new Date(),
    sourceVersion: version,
  };
  const keywords = [...doc.tags, ...doc.services.map((s) => s.name)].join(' ');

  return deps.db.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<{ source_version: Date | null }[]>`
      SELECT source_version FROM search_documents WHERE profile_id = ${doc.profileId}::uuid FOR UPDATE`;
    if (current?.source_version && current.source_version >= version) return false;
    if (!doc.visible) {
      await tx.searchDocument.deleteMany({ where: { profileId: doc.profileId } });
      return true;
    }
    await tx.searchDocument.upsert({
      where: { profileId: doc.profileId },
      create: { profileId: doc.profileId, ...fields },
      update: fields,
    });
    await tx.searchLocation.deleteMany({ where: { profileId: doc.profileId } });
    await tx.searchLocation.createMany({
      data: doc.locations.map((l) => ({ profileId: doc.profileId, lat: l.lat, lon: l.lon, city: l.city })),
    });
    await tx.searchHours.deleteMany({ where: { profileId: doc.profileId } });
    await tx.searchHours.createMany({
      data: doc.hours.map((h) => ({
        profileId: doc.profileId,
        dayOfWeek: h.dayOfWeek,
        opensAt: timeOf(h.opensAt),
        closesAt: timeOf(h.closesAt),
      })),
    });
    // name weighs most, then tags and services, then the description; accents are ignored
    await tx.$executeRaw`
      UPDATE search_documents SET search_vector =
        setweight(to_tsvector('simple', immutable_unaccent(lower(${doc.name}))), 'A') ||
        setweight(to_tsvector('simple', immutable_unaccent(lower(${keywords}))), 'B') ||
        setweight(to_tsvector('simple', immutable_unaccent(lower(${doc.description ?? ''}))), 'C')
      WHERE profile_id = ${doc.profileId}::uuid`;
    return true;
  });
}

export async function removeDocument(deps: SearchDeps, profileId: string): Promise<void> {
  await deps.db.searchDocument.deleteMany({ where: { profileId } });
}

// Rebuilds the index from profile-service (admin), e.g. after a missed event or a schema change.
export async function reindexAll(deps: SearchDeps) {
  const seen = new Set<string>();
  let indexed = 0;
  // the state read now is newer than every event already published
  const version = new Date();
  for (let page = 1; ; page++) {
    const result = await deps.profiles.get<SearchDocument[]>(
      `/internal/search-documents?page=${page}&size=200`,
    );
    for (const doc of result) {
      seen.add(doc.profileId);
      await indexDocument(deps, doc, version);
      if (doc.visible) indexed++;
    }
    if (result.length < 200) break;
  }
  const stale = await deps.db.searchDocument.deleteMany({ where: { profileId: { notIn: [...seen] } } });
  deps.logger.info({ indexed, removed: stale.count }, 'reindex finished');
  return { indexed, removed: stale.count };
}
