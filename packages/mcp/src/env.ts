import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * Loads the repo-root .env into process.env for local runs, without overriding variables already
 * set. Walks up from the working directory so it works from any app folder. Production sets real
 * environment variables and has no .env file, so this is a no-op there.
 */
export function loadRootEnv(start = process.cwd()) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    const file = path.join(dir, '.env')
    if (existsSync(file)) {
      const before = { ...process.env }
      process.loadEnvFile(file)
      for (const [k, v] of Object.entries(before)) process.env[k] = v
      return file
    }
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml')) || path.dirname(dir) === dir) return null
  }
}
