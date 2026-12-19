import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { legacy, controlled, initialize } from '../packages/spaces/control.mjs'
import { config, sync } from './start.mjs'
if (isMainThread) {
  process.umask(0o077)
  const opts = config(process.argv.includes('--demo'))
  if (!opts.demo && !controlled(opts.dir) && !legacy(opts.dir)) initialize(opts.dir)
  const flag = process.argv.indexOf('--space')
  if (flag !== -1 && !process.argv[flag + 1]) throw Error('Missing --space')
  if (controlled(opts.dir) && flag === -1)
    throw Error('Use --space work or --space personal. Assign sources in the web UI first.')
  const { sources } = await sync(
    {
      ...opts,
      space: flag === -1 ? undefined : process.argv[flag + 1],
      force: process.argv.includes('--full'),
    },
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
