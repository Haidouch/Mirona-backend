import { defineConfig } from 'vitest/config';

// runs against a running stack (docker compose), not against test doubles
export default defineConfig({
  test: {
    include: ['backend/e2e/**/*.e2e.test.ts'],
    testTimeout: 60_000,
  },
});
