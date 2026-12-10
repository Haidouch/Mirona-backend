import { forbidden, hasRole, notFound, type AuthUser, type SearchDocument } from '@mirona/shared';
import type { BusinessHours, Location, Media, Prisma, Profile, ServiceOffering } from '../db';

export type FullProfile = Profile & {
  locations: Location[];
  services: ServiceOffering[];
  media: Media[];
  hours: BusinessHours[];
};

export const FULL = {
  locations: { orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }] },
  services: { where: { active: true }, orderBy: [{ category: 'asc' }, { name: 'asc' }] },
  media: { orderBy: { uploadedAt: 'desc' } },
  hours: { orderBy: [{ dayOfWeek: 'asc' }, { opensAt: 'asc' }] },
} satisfies Prisma.ProfileInclude;

export const isPubliclyVisible = (profile: Pick<Profile, 'status' | 'visibility'>) =>
  profile.status === 'active' && profile.visibility === 'public';

export const canManage = (user: AuthUser | undefined, profile: Pick<Profile, 'ownerUserId'>) =>
  Boolean(user && (user.id === profile.ownerUserId || hasRole(user, 'admin')));

export function assertCanManage(user: AuthUser, profile: Pick<Profile, 'ownerUserId' | 'status'> | null) {
  if (!profile || profile.status === 'deleted') throw notFound('Profile');
  if (!canManage(user, profile)) throw forbidden('Only the owner of this profile can change it');
}

// a profile's type follows the owner's role: a barber manages a barber profile, a salon a salon profile
export function assertRoleAllowsType(user: AuthUser, type: Profile['type']) {
  if (hasRole(user, 'admin') || hasRole(user, type)) return;
  throw forbidden(`Only ${type} accounts can create a ${type} profile`);
}

export const money = (amount: Prisma.Decimal | number) => Number(amount);

export function toServiceView(service: ServiceOffering) {
  return {
    id: service.id,
    category: service.category,
    name: service.name,
    description: service.description,
    durationMins: service.durationMins,
    price: { amount: money(service.priceAmount), currency: service.priceCurrency },
    active: service.active,
  };
}

export function toProfileView(profile: FullProfile) {
  return {
    id: profile.id,
    type: profile.type,
    ownerUserId: profile.ownerUserId,
    name: profile.name,
    description: profile.description,
    phone: profile.phone,
    website: profile.website,
    socialLinks: profile.socialLinks,
    tags: profile.tags,
    certifications: profile.certifications,
    visibility: profile.visibility,
    status: profile.status,
    sponsored: profile.sponsored,
    timezone: profile.timezone,
    bookingRules: {
      manualConfirmation: profile.manualConfirmation,
      fullRefundHours: profile.fullRefundHours,
      partialRefundHours: profile.partialRefundHours,
      partialRefundPercent: profile.partialRefundPercent,
    },
    rating: { avg: money(profile.ratingAvg), count: profile.ratingCount },
    bookingCount: profile.bookingCount,
    locations: profile.locations.map(({ profileId: _profileId, ...location }) => location),
    services: profile.services.map(toServiceView),
    media: profile.media.map(({ profileId: _profileId, storageId: _storageId, ...media }) => media),
    hours: profile.hours.map(({ dayOfWeek, opensAt, closesAt }) => ({ dayOfWeek, opensAt, closesAt })),
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

// what search-service indexes; travels in ProfileUpdated so search never calls back
export function toSearchDocument(profile: FullProfile): SearchDocument {
  return {
    profileId: profile.id,
    type: profile.type,
    name: profile.name,
    description: profile.description,
    tags: profile.tags,
    services: profile.services.map((service) => ({
      id: service.id,
      name: service.name,
      durationMins: service.durationMins,
      priceAmount: money(service.priceAmount),
      priceCurrency: service.priceCurrency,
    })),
    locations: profile.locations.map((location) => ({
      lat: location.lat,
      lon: location.lon,
      city: location.city,
    })),
    rating: { avg: money(profile.ratingAvg), count: profile.ratingCount },
    hours: profile.hours.map(({ dayOfWeek, opensAt, closesAt }) => ({ dayOfWeek, opensAt, closesAt })),
    timezone: profile.timezone,
    sponsored: profile.sponsored,
    visible: isPubliclyVisible(profile),
  };
}
