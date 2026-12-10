import { defineConfig } from 'vitest/config';

// a throwaway Postgres: docker run -d --name mirona-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:5440:5432 postgres:16-alpine
// every run creates its own database (see tests/globalSetup.ts) and drops it at the end
process.env.TEST_PG_SERVER ??= 'postgresql://postgres:test@127.0.0.1:5440';
process.env.TEST_PG_DB ??= `booking_test_${Date.now()}`;

export default defineConfig({
  test: {
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: `${process.env.TEST_PG_SERVER}/${process.env.TEST_PG_DB}`,
      INTERNAL_TOKEN: 'test-internal-token-0123456789abcdef',
      BCRYPT_ROUNDS: '4',
      CORS_ORIGINS: 'http://localhost:3000',
      AUTH_JWKS_URL: 'http://auth.invalid/.well-known/jwks.json',
      PROFILE_SERVICE_URL: 'http://profile.invalid',
      AUTH_SERVICE_URL: 'http://auth.invalid',
      SCHEDULE_SERVICE_URL: 'http://schedule.invalid',
      PAYMENT_SERVICE_URL: 'http://payment.invalid',
    },
    globalSetup: ['tests/globalSetup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
