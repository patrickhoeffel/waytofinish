import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator'
import { drizzle as drizzlePglite, type PgliteDatabase } from 'drizzle-orm/pglite'
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator'
import * as schema from '@weftotum/schema'

/**
 * Two ways to run, one schema.
 *
 * - `postgres`: cloud mode. A server Postgres with the pgvector extension installed.
 * - `pglite`:   local mode. Postgres compiled to WASM, running inside the desktop process,
 *               data in a directory the user owns. pgvector is bundled.
 *
 * Everything above this module sees a Drizzle database and never cares which one it got.
 */
export type DbConfig =
  | { mode: 'postgres'; url: string }
  | { mode: 'pglite'; dataDir: string }

export type Db = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>

const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'drizzle')

/**
 * Opens the database. In local mode the embedded database belongs to this process, so pending
 * migrations are applied on open. In cloud mode migrations are a deploy step (`pnpm db:migrate`),
 * never something an API instance does on boot.
 */
export async function createDb(config: DbConfig): Promise<{ db: Db; close: () => Promise<void> }> {
  if (config.mode === 'postgres') {
    const { Pool } = await import('pg')
    const pool = new Pool({ connectionString: config.url })
    const db = drizzlePg(pool, { schema })
    return { db, close: () => pool.end() }
  }
  const { PGlite } = await import('@electric-sql/pglite')
  const { vector } = await import('@electric-sql/pglite-pgvector')
  const client = await PGlite.create({ dataDir: config.dataDir, extensions: { vector } })
  await client.exec('CREATE EXTENSION IF NOT EXISTS vector;')
  const db = drizzlePglite(client, { schema })
  await migratePglite(db, { migrationsFolder })
  return { db, close: () => client.close() }
}

/** Applies pending migrations. Used by the `db:migrate` CLI for cloud deploys. */
export async function runMigrations(db: Db, mode: 'postgres' | 'pglite') {
  if (mode === 'postgres') await migratePg(db as NodePgDatabase<typeof schema>, { migrationsFolder })
  else await migratePglite(db as PgliteDatabase<typeof schema>, { migrationsFolder })
}

export function dbConfigFromEnv(env: Record<string, string | undefined> = process.env): DbConfig {
  if (env.WEFTOTUM_MODE === 'local') {
    return { mode: 'pglite', dataDir: env.PGLITE_DATA_DIR ?? '.pglite' }
  }
  const url = env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is required in cloud mode')
  return { mode: 'postgres', url }
}

export { schema }
