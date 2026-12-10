import { z } from 'zod';

// Variables every service reads. Each service extends this with its own.
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url(),
  // shared secret for /internal/* calls between services (mTLS later)
  INTERNAL_TOKEN: z.string().min(24),
  // where the other services' JSON Web Key Set lives, to verify access tokens
  AUTH_JWKS_URL: z.string().url(),
  JWT_ISSUER: z.string().default('mirona-auth'),
  JWT_AUDIENCE: z.string().default('mirona'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  // RabbitMQ, which carries the events between services (amqp://user:password@host:5672)
  RABBITMQ_URL: z.string().url().default('amqp://localhost:5672'),
  // Swagger UI at /docs: on by default, off in production unless asked for
  API_DOCS: z.preprocess((value) => value || undefined, z.enum(['on', 'off']).optional()),
});

export const apiDocsEnabled = (env: { NODE_ENV: string; API_DOCS?: 'on' | 'off' }) =>
  env.API_DOCS ? env.API_DOCS === 'on' : env.NODE_ENV !== 'production';

export function parseEnv<T extends z.ZodTypeAny>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${problems}`);
  }
  return result.data;
}

// comma-separated list → array, e.g. CORS_ORIGINS
export const csv = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );
