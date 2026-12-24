import { defineConfig } from 'vitest/config';

/** Tests that talk to the real Gemini API. They need a key and bill session time; see docs/design. */
export default defineConfig({
  test: {
    include: ['test/live/**/*.test.ts'],
    environment: 'node',
    testTimeout: 180000,
    fileParallelism: false,
  },
});
