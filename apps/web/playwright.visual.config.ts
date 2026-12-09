import { defineConfig, devices } from '@playwright/test';

/**
 * Visual reference screenshots (apps/web/visual). Not part of CI: runs against a local dev
 * stack (web on :3000 with the API server on :4000 and a migrated database).
 */
export default defineConfig({
  testDir: './visual',
  workers: 1,
  timeout: 180_000,
  reporter: 'list',
  use: { baseURL: 'http://localhost:3000' },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
});
