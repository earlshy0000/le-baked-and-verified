import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  retries: 2,
  workers: 1,
  captureGitInfo: { commit: true },
  reporter: [['json', { outputFile: 'results.json' }]],
  projects: [{ name: 'desktop' }, { name: 'mobile' }],
});
