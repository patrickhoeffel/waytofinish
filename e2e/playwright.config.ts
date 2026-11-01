import { defineConfig, devices } from '@playwright/test'

// Overridable so two checkouts (e.g. parallel worktrees) can run the suite at the same time
const API = process.env.E2E_API_PORT ?? '4027'
const WEB = process.env.E2E_WEB_PORT ?? '5183'
/** The admin console; tests reach it with process.env.E2E_ADMIN_URL */
const ADMIN = process.env.E2E_ADMIN_PORT ?? String(Number(WEB) + 2)
/** A fixed, public test key, so stored credentials and AI keys work the same in CI as with a local .env */
const TEST_MASTER_KEY = Buffer.alloc(32, 7).toString('base64')
process.env.E2E_ADMIN_URL = `http://localhost:${ADMIN}`

/**
 * End-to-end tests drive the web app (and the admin console) against the API in local mode
 * (PGlite, no external services). The desktop shell reuses the same web build, so these cover it
 * too. Mobile is tested separately with Maestro.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: `http://localhost:${WEB}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm -C ../apps/api exec tsx src/server.ts',
      url: `http://localhost:${API}/health`,
      env: { WEFTOTUM_MODE: 'local', PGLITE_DATA_DIR: '.pglite-e2e', API_PORT: API, CORS_ORIGINS: `http://localhost:${WEB},http://localhost:${ADMIN}`, WEB_URL: `http://localhost:${WEB}`, CREDENTIAL_MASTER_KEY: TEST_MASTER_KEY },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    { command: `pnpm -C ../apps/web exec vite --port ${WEB} --strictPort`, url: `http://localhost:${WEB}`, env: { VITE_API_PROXY: `http://localhost:${API}` }, reuseExistingServer: false },
    { command: `pnpm -C ../apps/admin exec vite --port ${ADMIN} --strictPort`, url: `http://localhost:${ADMIN}`, env: { VITE_API_PROXY: `http://localhost:${API}` }, reuseExistingServer: false },
  ],
})
