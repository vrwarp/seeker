import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Live tests talk to the real Gemini API and cost money; they run only through `pnpm test:live`.
    exclude: ['test/live/**', 'node_modules/**', 'legacy/**'],
    environment: 'node',
    testTimeout: 30000,
  },
});
