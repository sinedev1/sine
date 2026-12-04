import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    env: { OFFLINE: '1', NODE_ENV: 'test', DISABLE_JOBS: '1', LLM_MODE: 'off', ANTHROPIC_API_KEY: '' },
    testTimeout: 20000,
    // One test file at a time: each file starts its own in-memory Postgres, and this keeps load low.
    fileParallelism: false,
  },
});
