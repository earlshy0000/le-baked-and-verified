import { defineConfig } from 'vitest/config';

// Integration tests against local tools, each opt-in: OLLAMA_IT=1 (Ollama, 04 §10), PDF_IT=1 (a browser).
export default defineConfig({
  test: {
    include: ['test/it/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 120_000,
  },
});
