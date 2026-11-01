import { createDb, dbConfigFromEnv } from '@weftotum/db'
import { PostgresVault, loadRootEnv, masterKeyFromEnv } from '@weftotum/mcp'
import { CommitmentExtractor, MeetingPrepAgent, setAiDb, setLlmKeyMaster, syncEveryone } from '@weftotum/agents'
import { preferenceDefaultsFromEnv, setPreferenceDefaults } from '@weftotum/schema'

/**
 * One scheduled pass over every connected source of every active account: mail and chat through
 * the extractor, calendars through calendar sync (and meeting prep). Run by Cloud Scheduler as a
 * Cloud Run Job every ten minutes, so syncing does not depend on anyone having the app open.
 * Accounts with "Sync in the background" off are skipped (hosted, that's the default until someone
 * turns it on); their Sync button still works.
 * Logs counts only: no names, addresses or message text.
 */
loadRootEnv()
// Same defaults as the server: hosted, an account that never chose has background sync off
setPreferenceDefaults(preferenceDefaultsFromEnv(process.env))
const CONCURRENCY = Number(process.env.SYNC_CONCURRENCY ?? 3)

const config = dbConfigFromEnv()
const { db, close } = await createDb(config)
const key = process.env.CREDENTIAL_MASTER_KEY
if (!key) throw new Error('CREDENTIAL_MASTER_KEY is required: connections cannot be read without it')
const vault = new PostgresVault(db, key)
setAiDb(db)
// Users who chose their own AI key sync on it
setLlmKeyMaster(masterKeyFromEnv())
const extractor = new CommitmentExtractor()
let prepAgent: MeetingPrepAgent | undefined
try { prepAgent = new MeetingPrepAgent() } catch { prepAgent = undefined }

const started = Date.now()
const totals = await syncEveryone({ db, vault, extractor, prepAgent, concurrency: CONCURRENCY })
// Counts only: account labels and errors can name people, so they stay out of the log
const { needsSignIn, errors, ...counts } = totals
for (const e of errors) console.error(`a connection failed: ${e.error.slice(0, 200)}`)
console.log(JSON.stringify({ job: 'sync-all', ...counts, needsSignIn: needsSignIn.length, ms: Date.now() - started }))
await close()
// Fail the run only when nothing worked, so one broken connection does not page anyone
process.exit(totals.connections > 0 && totals.failed === totals.connections ? 1 : 0)
