import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    env: { OFFLINE: '1', NODE_ENV: 'test' },
    testTimeout: 20000,
  },
});
