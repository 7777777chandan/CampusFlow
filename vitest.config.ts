import 'dotenv/config';
import { defineConfig } from 'vitest/config';

const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://campusflow:campusflow@localhost:5432/campusflow_test';

// The tests empty every table. This stops them from ever touching real data.
if (!new URL(url).pathname.endsWith('_test')) {
  throw new Error('TEST_DATABASE_URL must point to a database whose name ends in "_test"');
}

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: 'tests/global-setup.ts',
    // All files share one database, so they must not run at the same time.
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: url,
      JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
      LOG_LEVEL: 'silent',
      BCRYPT_ROUNDS: '4', // fast on purpose; production uses 10 or more
      AUTH_IP_LIMIT: '100000',
      LOGIN_ATTEMPT_LIMIT: '5',
      ALLOWED_EMAIL_DOMAINS: '',
    },
  },
});
