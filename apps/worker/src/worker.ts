import { fileURLToPath } from 'node:url'
import { NativeConnection, Worker } from '@temporalio/worker'
import { loadRootEnv } from '@weftotum/mcp'
import * as activities from './activities'

loadRootEnv()

export const TASK_QUEUE = 'weftotum'

const connection = await NativeConnection.connect({ address: process.env.TEMPORAL_ADDRESS ?? 'localhost:7233' })
const worker = await Worker.create({
  connection,
  namespace: process.env.TEMPORAL_NAMESPACE ?? 'default',
  taskQueue: TASK_QUEUE,
  workflowsPath: fileURLToPath(new URL('./workflows/index.ts', import.meta.url)),
  activities,
})
console.log(`weftotum worker on queue "${TASK_QUEUE}"`)
await worker.run()
