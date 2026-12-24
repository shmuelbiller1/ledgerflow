import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // Runs after the server below is up and before the first test.
  globalSetup: './e2e/helpers/warmScreens.ts',
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}-{projectName}-{platform}{ext}',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Run tests in parallel across the CI runner's CPUs (ubuntu-latest has 4 vCPUs).
  // fullyParallel is already true, so workers: 1 was needlessly serialising the suite.
  workers: process.env.CI ? 4 : undefined,
  // The development server hands a page out as about 650 separate files, and every test starts with an empty browser. With
  // four pages at once on a busy CI machine that alone took more than the usual 5 seconds, so a test that opened or
  // reloaded a page gave up while the screen still said "Loading…". What a test checks is the same; it waits longer.
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    ...(process.env.LF_CROSS_ENGINE === '1'
      ? [
          {
            name: 'firefox',
            testMatch: /cross-engine-(security|excel)\.spec\.ts/,
            use: { ...devices['Desktop Firefox'] },
          },
          {
            name: 'webkit',
            testMatch: /cross-engine-(security|excel)\.spec\.ts/,
            use: { ...devices['Desktop Safari'] },
          },
        ]
      : []),
  ],
  webServer: process.env.LF_EXTERNAL_WEB_SERVER === '1'
    ? undefined
    : {
        command: 'npm run dev',
        url: 'http://localhost:3000',
        reuseExistingServer: !process.env.CI,
        timeout: 120 * 1000,
      },
});
