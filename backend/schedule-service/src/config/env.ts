import { baseEnvSchema, csv, parseEnv } from '@mirona/shared';
import { z } from 'zod';

const schema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().positive().default(5003),
    CORS_ORIGINS: csv,
    PROFILE_SERVICE_URL: z.string().url(),
    // spec 5.9: how long a provisional hold lasts (10 minutes by default)
    LOCK_TTL_MS: z.coerce.number().int().min(10_000).default(600_000),
    MAX_LOCK_TTL_MS: z.coerce.number().int().min(10_000).default(1_800_000),
    // how often expired holds are released
    SWEEP_INTERVAL_MS: z.coerce.number().int().min(1000).default(30_000),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.CORS_ORIGINS.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'required in production' });
    }
  });

export type ScheduleEnv = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): ScheduleEnv => parseEnv(schema, source);
