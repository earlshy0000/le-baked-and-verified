import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['test/it/**', 'test/fixtures/**', 'node_modules/**'],
    env: { BAKE_VERIFY_AI: 'off' },
    // Many tests spawn the CLI through tsx; 5 s (the default) fails them on a busy machine.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary', 'lcov'],
      thresholds: {
        // 05 roadmap: src/core >= 90%. Empty until core code exists.
        'src/core/**': { lines: 90, functions: 90, branches: 90, statements: 90 },
      },
    },
  },
});
