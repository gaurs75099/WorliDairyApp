import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 20000,
    globalSetup: ['./tests/globalSetup.ts'],
    env: {
      DATABASE_URL: 'file:./test.db',
      NODE_ENV: 'test',
      RAZORPAY_KEY_ID: '',
      RAZORPAY_KEY_SECRET: '',
      RAZORPAY_WEBHOOK_SECRET: '',
      RAZORPAY_ALLOW_TEST_FALLBACK: 'false',
    },
  },
});
