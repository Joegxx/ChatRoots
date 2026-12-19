import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { config, sync } from './start.mjs'
if (isMainThread) {
  process.umask(0o077)
  const { sources } = await sync(
    { ...config(process.argv.includes('--demo')), force: process.argv.includes('--full') },
    (msg) => {
      if ('ok' in msg)
        console.log(
          msg.id,
          msg.ok ? 'OK' : 'incomplete',
          msg.ms || 0,
          'ms',
          msg.reused || 0,
          'cached',
          JSON.stringify(msg.issues),
        )
    },
  )
  console.table(
    sources.map(({ id, sessions, messages, memories, rules, failed }) => ({
      id,
      sessions,
      messages,
      memories,
      rules,
      failed,
    })),
  )
  if (sources.some((s) => s.failed)) process.exitCode = 1
} else {
  await sync(workerData, (progress) => parentPort.postMessage(progress))
}
