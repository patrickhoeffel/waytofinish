import { defineConfig, devices } from '@playwright/test'

/**
 * End-to-end tests drive the web app against the API in local mode (PGlite, no external services).
 * The desktop shell reuses the same web build, so these cover it too. Mobile is tested separately
 * with Maestro.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: 'http://localhost:5183', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm -C ../apps/api exec tsx src/server.ts',
      url: 'http://localhost:4027/health',
      env: { WEFTOTUM_MODE: 'local', PGLITE_DATA_DIR: '.pglite-e2e', API_PORT: '4027', CORS_ORIGINS: 'http://localhost:5183', WEB_URL: 'http://localhost:5183' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    { command: 'pnpm -C ../apps/web exec vite --port 5183 --strictPort', url: 'http://localhost:5183', env: { VITE_API_PROXY: 'http://localhost:4027' }, reuseExistingServer: false },
  ],
})
