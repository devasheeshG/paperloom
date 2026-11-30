import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4818'

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.e2e.ts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4818 --strictPort',
    url: baseURL,
  },
})
