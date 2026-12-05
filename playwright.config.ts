import { defineConfig, devices } from '@playwright/test';

// Run through `npm run test:e2e`, which starts an isolated test instance (its own
// database, media, port, and random owner and moderator passwords) and sets BASE_URL.
const baseURL = process.env.BASE_URL ?? 'http://127.0.0.1:18080';
// Every test starts as a returning visitor (intro already seen); tests/e2e/intro.spec.ts
// opts out to exercise the first-visit intro.
const returningVisitor = {
  cookies: [],
  origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: 'milfStudios.introSeen', value: 'e2e' }] }],
};

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e-results.json' }]],
  use: {
    baseURL,
    trace: 'off',
    screenshot: 'only-on-failure',
    locale: 'en-US',
    timezoneId: 'UTC',
    storageState: returningVisitor,
  },
  projects: [
    {
      name: 'desktop-chromium',
      testIgnore: /mobile\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // WebKit is not installed in the build workspace, so the iPhone profile (size,
      // touch, mobile user agent) runs on Chromium. See TEST-REPORT.md.
      name: 'mobile-touch-emulated',
      testMatch: /(mobile|intro)\.spec\.ts/,
      use: { ...devices['iPhone 13'], browserName: process.env.MOBILE_BROWSER === 'webkit' ? 'webkit' : 'chromium' },
    },
  ],
});
