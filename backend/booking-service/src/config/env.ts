import { baseEnvSchema, csv, parseEnv } from '@mirona/shared';
import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const schema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().positive().default(5001),
    CORS_ORIGINS: csv,
    AUTH_SERVICE_URL: z.string().url(),
    PROFILE_SERVICE_URL: z.string().url(),
    SCHEDULE_SERVICE_URL: z.string().url(),
    PAYMENT_SERVICE_URL: z.string().url(),
    // how long a slot is held while the client pays
    PAYMENT_HOLD_MS: z.coerce.number().int().min(60_000).default(600_000),
    // a booking waiting for the barber's answer is cancelled after this long
    BARBER_RESPONSE_HOURS: z.coerce.number().int().min(1).default(24),
    RESCHEDULE_MIN_HOURS: z.coerce.number().int().min(0).default(2),
    MAX_RESCHEDULES: z.coerce.number().int().min(0).default(3),
    // spec 6.3: clients with this many no-shows in 90 days must pay online
    NO_SHOW_LIMIT: z.coerce.number().int().min(1).default(2),
    SWEEP_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),
    APP_NAME: z.string().default('Mirona'),
    SMTP_HOST: optional,
    SMTP_PORT: z.preprocess((value) => value || undefined, z.coerce.number().int().positive().optional()),
    SMTP_USER: optional,
    SMTP_PASS: optional,
    SMTP_FROM: optional,
    TWILIO_ACCOUNT_SID: optional,
    TWILIO_AUTH_TOKEN: optional,
    TWILIO_FROM: optional,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    if (env.CORS_ORIGINS.length === 0)
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'required in production' });
    if (!env.SMTP_HOST)
      ctx.addIssue({ code: 'custom', path: ['SMTP_HOST'], message: 'required in production (reminders)' });
  });

export type BookingEnv = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): BookingEnv => parseEnv(schema, source);
