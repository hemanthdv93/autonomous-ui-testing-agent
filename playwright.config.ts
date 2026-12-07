import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
  ],
});
