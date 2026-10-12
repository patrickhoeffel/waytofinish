import { createDb, dbConfigFromEnv, runMigrations } from './index'

const config = dbConfigFromEnv()
const { db, close } = await createDb(config)
await runMigrations(db, config.mode)
await close()
console.log(`migrations applied (${config.mode})`)
