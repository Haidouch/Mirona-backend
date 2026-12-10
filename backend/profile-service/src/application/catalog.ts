import { badRequest, notFound, validationError, type AuthUser } from '@mirona/shared';
import { assertCanManage, toServiceView } from '../domain/profile';
import type { ProfileDeps } from './deps';
import { withProfileEvent } from './profiles';

async function managed(deps: ProfileDeps, user: AuthUser, profileId: string) {
  const profile = await deps.db.profile.findUnique({ where: { id: profileId } });
  assertCanManage(user, profile);
  return profile!;
}

// --- services (coupe, rasage...) with duration and price ---

export interface ServiceInput {
  category?: string;
  name?: string;
  description?: string | null;
  durationMins?: number;
  priceAmount?: number;
  priceCurrency?: string;
  active?: boolean;
}

export async function listServices(deps: ProfileDeps, profileId: string) {
  const profile = await deps.db.profile.findUnique({
    where: { id: profileId },
    include: { services: { where: { active: true }, orderBy: [{ category: 'asc' }, { name: 'asc' }] } },
  });
  if (!profile || profile.status !== 'active') throw notFound('Profile');
  return profile.services.map(toServiceView);
}

export async function addService(
  deps: ProfileDeps,
  user: AuthUser,
  profileId: string,
  input: Required<Omit<ServiceInput, 'description' | 'active'>> & ServiceInput,
) {
  await managed(deps, user, profileId);
  const service = await withProfileEvent(deps, profileId, (tx) =>
    tx.serviceOffering.create({ data: { ...input, profileId } }),
  );
  return toServiceView(service);
}

export async function updateService(
  deps: ProfileDeps,
  user: AuthUser,
  profileId: string,
  serviceId: string,
  input: ServiceInput,
) {
  await managed(deps, user, profileId);
  const existing = await deps.db.serviceOffering.findFirst({ where: { id: serviceId, profileId } });
  if (!existing) throw notFound('Service');
  const service = await withProfileEvent(deps, profileId, (tx) =>
    tx.serviceOffering.update({ where: { id: serviceId }, data: input }),
  );
  return toServiceView(service);
}

// deactivated rather than deleted: existing bookings still point to it
export async function removeService(deps: ProfileDeps, user: AuthUser, profileId: string, serviceId: string) {
  await managed(deps, user, profileId);
  await withProfileEvent(deps, profileId, async (tx) => {
    const result = await tx.serviceOffering.updateMany({
      where: { id: serviceId, profileId },
      data: { active: false },
    });
    if (result.count === 0) throw notFound('Service');
  });
}

// --- locations ---

export interface LocationInput {
  label?: string | null;
  address: string;
  city?: string | null;
  country?: string;
  lat?: number;
  lon?: number;
  isPrimary?: boolean;
}

export async function addLocation(
  deps: ProfileDeps,
  user: AuthUser,
  profileId: string,
  input: LocationInput,
) {
  const profile = await managed(deps, user, profileId);
  const count = await deps.db.location.count({ where: { profileId } });
  if (profile.type === 'barber' && count >= 1) {
    throw badRequest('A barber profile has one location; salons can have several', 'TOO_MANY_LOCATIONS');
  }
  const country = input.country ?? 'MA';
  const coordinates =
    input.lat !== undefined && input.lon !== undefined
      ? { lat: input.lat, lon: input.lon }
      : await deps.geocoder.locate(input.address, input.city ?? null, country);
  const isPrimary = input.isPrimary ?? count === 0;

  const location = await withProfileEvent(deps, profileId, async (tx) => {
    if (isPrimary) await tx.location.updateMany({ where: { profileId }, data: { isPrimary: false } });
    return tx.location.create({
      data: {
        profileId,
        label: input.label ?? null,
        address: input.address,
        city: input.city ?? null,
        country,
        isPrimary,
        ...coordinates,
      },
    });
  });
  const { profileId: _profileId, ...view } = location;
  return view;
}

export async function removeLocation(
  deps: ProfileDeps,
  user: AuthUser,
  profileId: string,
  locationId: string,
) {
  await managed(deps, user, profileId);
  await withProfileEvent(deps, profileId, async (tx) => {
    const result = await tx.location.deleteMany({ where: { id: locationId, profileId } });
    if (result.count === 0) throw notFound('Location');
  });
}

// --- generic weekly hours ---

export interface HoursInput {
  dayOfWeek: number;
  opensAt: string;
  closesAt: string;
}

export async function replaceHours(
  deps: ProfileDeps,
  user: AuthUser,
  profileId: string,
  hours: HoursInput[],
) {
  await managed(deps, user, profileId);
  for (const [index, slot] of hours.entries()) {
    if (slot.opensAt >= slot.closesAt) {
      throw validationError([{ field: `${index}.closesAt`, message: 'must be after opensAt' }]);
    }
    const overlapping = hours.some(
      (other, j) =>
        j !== index &&
        other.dayOfWeek === slot.dayOfWeek &&
        other.opensAt < slot.closesAt &&
        slot.opensAt < other.closesAt,
    );
    if (overlapping)
      throw validationError([{ field: `${index}`, message: 'overlaps another range the same day' }]);
  }
  await withProfileEvent(deps, profileId, async (tx) => {
    await tx.businessHours.deleteMany({ where: { profileId } });
    await tx.businessHours.createMany({ data: hours.map((h) => ({ ...h, profileId })) });
  });
  return hours;
}

// --- media (photos, portfolio) ---

export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;

export async function addMedia(
  deps: ProfileDeps,
  user: AuthUser,
  profileId: string,
  file: { buffer: Buffer; mimetype: string } | undefined,
  caption: string | null,
) {
  await managed(deps, user, profileId);
  if (!file) throw validationError([{ field: 'file', message: 'is required' }]);
  const stored = await deps.media.upload(file);
  try {
    const media = await withProfileEvent(deps, profileId, (tx) =>
      tx.media.create({
        data: { profileId, url: stored.url, storageId: stored.storageId, type: stored.type, caption },
      }),
    );
    const { storageId: _storageId, profileId: _profileId, ...view } = media;
    return view;
  } catch (error) {
    await deps.media.remove(stored.storageId).catch(() => undefined);
    throw error;
  }
}

export async function removeMedia(deps: ProfileDeps, user: AuthUser, profileId: string, mediaId: string) {
  await managed(deps, user, profileId);
  const media = await deps.db.media.findFirst({ where: { id: mediaId, profileId } });
  if (!media) throw notFound('Media');
  await withProfileEvent(deps, profileId, (tx) => tx.media.delete({ where: { id: mediaId } }));
  await deps.media
    .remove(media.storageId)
    .catch((err: unknown) => deps.logger.warn({ err, mediaId }, 'media cleanup failed'));
}
