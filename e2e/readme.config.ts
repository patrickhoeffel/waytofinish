import { defineConfig } from '@playwright/test'
import base from './playwright.config'

type Server = { command: string; env?: Record<string, string> }

/**
 * Takes the screenshots in docs/images for the README: `pnpm docs:screenshots`. Same servers as
 * the end-to-end tests, but the API starts on its own empty database each time, filled with
 * made-up demo data by readme/screenshots.ts.
 */
const [api, ...rest] = base.webServer as Server[]
export default defineConfig({
  ...base,
  testDir: './readme',
  testMatch: 'screenshots.ts',
  reporter: 'list',
  use: { ...base.use, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' },
  webServer: [
    { ...api!, command: `rm -rf ../apps/api/.pglite-readme && ${api!.command}`, env: { ...api!.env, PGLITE_DATA_DIR: '.pglite-readme' } },
    ...rest,
  ] as typeof base.webServer,
})
