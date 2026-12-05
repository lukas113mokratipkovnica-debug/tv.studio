import { defineConfig } from '@playwright/test';

// Screenshot and page-weight capture (not a pass/fail suite). Run through the isolated
// test instance: npm run test:e2e -- --config playwright.capture.config.ts
// CAPTURE_LABEL names the output folder under docs/screenshots/ (for example "after").
export default defineConfig({
  testDir: './tests/capture',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://127.0.0.1:14173',
    trace: 'off',
    locale: 'en-US',
    timezoneId: 'UTC',
  },
});
