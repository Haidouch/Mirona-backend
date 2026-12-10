import { baseEnvSchema, csv, parseEnv } from '@mirona/shared';
import { z } from 'zod';

const schema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().positive().default(5004),
    CORS_ORIGINS: csv,
    // reindex pulls every profile from here
    PROFILE_SERVICE_URL: z.string().url(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.CORS_ORIGINS.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'required in production' });
    }
  });

export type SearchEnv = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): SearchEnv => parseEnv(schema, source);
