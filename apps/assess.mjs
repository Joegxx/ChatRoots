import { existsSync } from 'node:fs'
import { json } from 'node:stream/consumers'
import { join } from 'node:path'
import { resolveStore } from '../packages/spaces/control.mjs'
import { config } from './start.mjs'
import { store } from '../packages/store/service.mjs'

process.umask(0o077)
const args = process.argv.slice(2)
const flag = args.indexOf('--space')
const dir = resolveStore(config(args.includes('--demo')).dir, flag === -1 ? undefined : args[flag + 1])
if (!existsSync(join(dir, 'memory.sqlite')) || !existsSync(join(dir, 'sessions.sqlite')))
  throw Error('No local index')
const db = store(dir)
try {
  const mode = args[0] || 'status'
  if (mode === 'status') {
    console.log(JSON.stringify({ unassessed: db.pendingAssessments().length }))
  } else if (mode === 'pending') {
    if (process.stdout.isTTY) throw Error('Refusing to print private memory text to a terminal')
    process.stdout.write(JSON.stringify(db.pendingAssessments()))
  } else if (mode === 'apply') {
    if (process.stdin.isTTY) throw Error('Expected a JSON array on standard input')
    const result = await json(process.stdin)
    console.log(JSON.stringify({ assessed: db.assess(result) }))
  } else if (mode === 'reassess') {
    if (process.stdin.isTTY) throw Error('Expected an existing batch and revised suggestions')
    const { batch, entries } = await json(process.stdin)
    console.log(JSON.stringify(db.reassess(batch, entries)))
  } else throw Error('Expected status, pending, apply or reassess')
} catch {
  console.error(
    'No assessment saved. Check the command, current scope, revision, languages and batch contents.',
  )
  process.exitCode = 1
} finally {
  db.close()
}
