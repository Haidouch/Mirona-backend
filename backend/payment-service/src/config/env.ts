import { baseEnvSchema, csv, parseEnv } from '@mirona/shared';
import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const schema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().positive().default(5006),
    CORS_ORIGINS: csv,
    // Stripe test keys (sk_test_..., whsec_...) in development; kept out of the code (spec 8.9)
    STRIPE_SECRET_KEY: optional,
    STRIPE_WEBHOOK_SECRET: optional,
    // platform commission taken from each payout, in percent
    PLATFORM_FEE_PERCENT: z.coerce.number().min(0).max(50).default(10),
    PAYOUT_DELAY_DAYS: z.coerce.number().int().min(0).default(7),
    PROFILE_SERVICE_URL: z.string().url(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const key of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] as const) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required in production' });
    }
    if (env.CORS_ORIGINS.length === 0)
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'required in production' });
  });

export type PaymentEnv = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): PaymentEnv => parseEnv(schema, source);
