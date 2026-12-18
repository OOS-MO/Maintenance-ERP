import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    env: {
      DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${process.env.PG_TEST_PORT ?? 54330}/oos_erp_test?schema=public`,
      JWT_ACCESS_SECRET: "test-only-secret-not-for-production-0123456789",
      SEED_ADMIN_EMAIL: "admin@test.local",
      SEED_ADMIN_PASSWORD: "TestAdmin@123!",
      PORT: "4100",
      DISABLE_RATE_LIMIT: "true",
      LOG_LEVEL: "warn",
    },
  },
});
