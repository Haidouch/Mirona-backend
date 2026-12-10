import { baseEnvSchema, csv, parseEnv } from '@mirona/shared';
import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const schema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().positive().default(5002),
    CORS_ORIGINS: csv,
    CLOUDINARY_CLOUD_NAME: optional,
    CLOUDINARY_API_KEY: optional,
    CLOUDINARY_API_SECRET: optional,
    CLOUDINARY_FOLDER: z.string().default('mirona'),
    // e.g. https://nominatim.openstreetmap.org: turns an address into coordinates when none are given
    GEOCODING_URL: optional,
    AUTH_SERVICE_URL: z.string().url(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const key of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'] as const) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required in production' });
    }
    if (env.CORS_ORIGINS.length === 0)
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'required in production' });
  });

export type ProfileEnv = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): ProfileEnv => parseEnv(schema, source);
