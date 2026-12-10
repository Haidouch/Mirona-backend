import { pageQuery } from '@mirona/shared';
import { z } from 'zod';

const id = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:mm');
const url = z.string().trim().url().max(500);

export const idParam = z.object({ id });
export const childParam = z.object({ id, childId: id });
export const memberParam = z.object({ id, barberId: id });

const profileFields = {
  name: text(120),
  description: z.string().trim().max(5000).nullable(),
  phone: z.string().trim().max(25).nullable(),
  website: url.nullable(),
  socialLinks: z.record(z.enum(['instagram', 'facebook', 'tiktok', 'youtube', 'x', 'whatsapp']), url),
  tags: z.array(text(40)).max(30),
  certifications: z.array(text(120)).max(30),
  visibility: z.enum(['public', 'private']),
  timezone: z.string().trim().min(3).max(60),
  manualConfirmation: z.boolean(),
  fullRefundHours: z.number().int().min(0).max(720),
  partialRefundHours: z.number().int().min(0).max(720),
  partialRefundPercent: z.number().int().min(0).max(100),
};

export const createProfileBody = z
  .object({ type: z.enum(['barber', 'salon']), ownerUserId: id.optional(), ...profileFields })
  .partial({
    description: true,
    phone: true,
    website: true,
    socialLinks: true,
    tags: true,
    certifications: true,
    visibility: true,
    timezone: true,
    manualConfirmation: true,
    fullRefundHours: true,
    partialRefundHours: true,
    partialRefundPercent: true,
  })
  .strict();

export const updateProfileBody = z
  .object(profileFields)
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'send at least one field');

export const moderateBody = z
  .object({ sponsored: z.boolean().optional(), status: z.enum(['active', 'suspended']).optional() })
  .refine((body) => Object.keys(body).length > 0, 'send at least one field');

export const listProfilesQuery = pageQuery.extend({
  type: z.enum(['barber', 'salon']).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  tags: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    )
    .optional(),
  city: z.string().trim().min(1).max(80).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lon: z.coerce.number().min(-180).max(180).optional(),
  radiusKm: z.coerce.number().positive().max(200).default(10),
  // z.coerce.boolean() would read 'false' as true
  mine: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

// prices: a positive amount with at most 2 decimals and an ISO 4217 currency (spec 4.7)
const price = z.number().positive().max(100000).multipleOf(0.01);
const currency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code, e.g. MAD');

export const serviceBody = z
  .object({
    category: text(40),
    name: text(120),
    description: z.string().trim().max(1000).nullable().optional(),
    durationMins: z.number().int().min(5).max(480),
    priceAmount: price,
    priceCurrency: currency.default('MAD'),
  })
  .strict();

export const updateServiceBody = z
  .object({
    category: text(40),
    name: text(120),
    description: z.string().trim().max(1000).nullable(),
    durationMins: z.number().int().min(5).max(480),
    priceAmount: price,
    priceCurrency: currency,
    active: z.boolean(),
  })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'send at least one field');

export const locationBody = z
  .object({
    label: z.string().trim().max(80).nullable().optional(),
    address: text(300),
    city: z.string().trim().max(80).nullable().optional(),
    country: z.string().trim().toUpperCase().length(2).default('MA'),
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    isPrimary: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) => (body.lat === undefined) === (body.lon === undefined),
    'send both lat and lon, or neither',
  );

export const hoursBody = z
  .array(z.object({ dayOfWeek: z.number().int().min(0).max(6), opensAt: time, closesAt: time }).strict())
  .max(28);

export const mediaBody = z.object({ caption: z.string().trim().max(300).optional() });

export const inviteBody = z.object({ barberId: id });

export const reviewBody = z
  .object({
    bookingId: id,
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().max(2000).nullable().default(null),
  })
  .strict();

export const reviewHiddenBody = z.object({ hidden: z.boolean() });

export const clientBody = z
  .object({
    name: text(100),
    phone: z.string().trim().max(25).nullable(),
    avatarUrl: url.nullable(),
    preferences: z.record(z.unknown()),
  })
  .partial()
  .strict();

export const reviewsQuery = pageQuery;
export const internalPageQuery = pageQuery.extend({
  size: z.coerce.number().int().min(1).max(500).default(200),
});
