// Browser tests of the page itself. Run: cd tests; npm ci; npx playwright install chromium; npm test
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: '.',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:8099', trace: 'retain-on-failure', screenshot: 'only-on-failure', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'node serve.js 8099', url: 'http://127.0.0.1:8099/', reuseExistingServer: false },
});
