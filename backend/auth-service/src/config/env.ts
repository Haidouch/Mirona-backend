import { baseEnvSchema, csv, parseEnv } from '@mirona/shared';
import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const schema = baseEnvSchema
  .omit({ AUTH_JWKS_URL: true })
  .extend({
    PORT: z.coerce.number().int().positive().default(5005),
    REDIS_URL: optional,
    // PKCS#8 PEM. Without it (development, tests) a throwaway key is generated at start-up.
    JWT_PRIVATE_KEY: optional,
    JWT_KEY_ID: z.string().default('mirona-1'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
    PASSWORD_MIN_LENGTH: z.coerce.number().int().min(8).default(8),
    OTP_TTL_MINUTES: z.coerce.number().int().min(2).max(10).default(5),
    // 32 bytes, base64: encrypts TOTP secrets at rest
    MFA_ENCRYPTION_KEY: optional,
    APP_NAME: z.string().default('Mirona'),
    // the front end, for password-reset links
    APP_URL: z.string().url().default('http://localhost:8080'),
    CORS_ORIGINS: csv,
    GOOGLE_CLIENT_ID: optional,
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
    for (const key of [
      'JWT_PRIVATE_KEY',
      'MFA_ENCRYPTION_KEY',
      'REDIS_URL',
      'SMTP_HOST',
      'SMTP_FROM',
    ] as const) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required in production' });
    }
    if (env.CORS_ORIGINS.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'required in production' });
    }
  });

export type AuthEnv = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): AuthEnv => parseEnv(schema, source);
