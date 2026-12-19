import { version } from '../apps/version.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { store } from '../packages/store/service.mjs'
import { sync } from '../apps/start.mjs'
import { digest } from '../packages/plugin-sdk/ids.mjs'
import kiro from '../plugins/kiro/index.mjs'
import { decode } from '../packages/store/transfer.mjs'

function example(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roots-delivery-')))
  const dir = join(root, 'index')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'workspace')
  const nested = join(cwd, 'child')
  mkdirSync(nested, { recursive: true })
  const db = store(dir)
  t.after(() => db.close())
  const project = 'p-' + digest(cwd).slice(0, 24)
  const other = 'p-' + digest(nested).slice(0, 24)
  const publish = () =>
    db.publish({
      id: 'sample',
      label: 'Sample',
      issues: {},
      sessions: [],
      memories: [],
      projects: [{ id: project, path: cwd, label: 'Workspace' }],
    })
  publish()
  const propose = (scope, body) => {
    const [id] = db.delivery.propose(scope, 'cli', [
      { title: 'Example', body, categories: ['guide', 'fact'] },
    ])
    return id
  }
  const approve = (scope, body) => {
    const id = propose(scope, body)
    db.review(scope, id, 'confirmed')
    return id
  }
  const run = (args, input = '', expected = 0) => {
    const result = spawnSync(process.execPath, ['apps/cli.mjs', ...args], {
      encoding: 'utf8',
      input,
      timeout: 15000,
      env: { ...process.env, CHATROOTS_DATA_DIR: dir },
    })
    assert.equal(result.status, expected, result.stderr)
    return result.stdout.trim()
  }
  return { root, dir, cwd, nested, project, other, db, publish, propose, approve, run }
}
test('scope, boundaries, current decision and character budget govern every client', (t) => {
  const { cwd, nested, project, db, propose, approve, run } = example(t)
  assert.equal(db.delivery.projectFor(nested), project)
  mkdirSync(join(nested, '.git'))
  assert.throws(() => db.delivery.projectFor(nested))
  const one = approve(project, 'Store amount in cents.')
  const second = approve(null, 'Check units.')
  propose(project, 'Private pending')
  const args = ['context', '--cwd', cwd]
  assert.deepEqual(
    JSON.parse(run(args)).items.map((r) => r.id),
    [one, second],
  )
  assert.deepEqual(
    JSON.parse(run(['context', '--global'])).items.map((r) => r.id),
    [second],
  )
  assert.equal(JSON.parse(run([...args, '--budget', '5'])).items.length, 0)
  assert.equal(JSON.parse(run([...args, '--query', 'AMOUNT'])).items.length, 1)
  assert.equal(JSON.parse(run([...args, '--limit', '1'])).items.length, 1)
  db.feedback(project, one, 'outdated')
  assert.equal(JSON.parse(run(args)).items.length, 1)
  assert.equal(db.context(project).length, 1)
  run(['hook', '--cwd', cwd], JSON.stringify({ hook_event_name: 'SessionStart', cwd: nested }), 1)
  const hook = JSON.parse(
    run(['hook', '--cwd', cwd], JSON.stringify({ hook_event_name: 'SessionStart', cwd })),
  )
  assert.match(hook.hookSpecificOutput.additionalContext, /Check units/)
  assert.equal(db.delivery.activity().find((x) => x.channel === 'hook').delivered, 1)
  assert.equal(db.delivery.activity().find((x) => x.channel === 'cli').searches, 6)
  assert.throws(() =>
    db.delivery.propose(null, 'cli', [{ title: 'Missing', body: 'api_key=example_bad_secret' }]),
  )
})
test('MCP process negotiates, pins scope, rejects unknown arguments, proposes only on opt-in', (t) => {
  const { cwd, project, db, approve, run } = example(t)
  approve(project, 'Example knowledge')
  const messages =
    [
      { id: 0, method: 'tools/list' },
      {
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'test', version: '1' },
          capabilities: {},
        },
      },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'chatroots_search', arguments: { project: 'other' } } },
      { id: 4, method: 'tools/call', params: { name: 'chatroots_search' } },
      {
        id: 5,
        method: 'tools/call',
        params: {
          name: 'chatroots_propose',
          arguments: { title: 'Draft', body: 'Never approve automatically' },
        },
      },
      { id: 6, method: 'ping' },
    ]
      .map((r) => JSON.stringify({ jsonrpc: '2.0', ...r }))
      .join('\n') + '\n'
  function invoke(extra = []) {
    return run(['mcp', '--cwd', cwd, ...extra], messages)
      .split('\n')
      .map((line) => JSON.parse(line))
  }
  const rows = invoke()
  assert.ok(rows[0].error)
  assert.equal(rows[1].result.serverInfo.version, version)
  assert.equal(rows[2].result.tools.length, 1)
  assert.ok(rows[3].error)
  assert.match(rows[4].result.content[0].text, /Example knowledge/)
  assert.ok(rows[5].error)
  assert.deepEqual(rows[6].result, {})
  const writable = invoke(['--allow-proposals'])
  assert.equal(writable[2].result.tools.length, 2)
  assert.match(writable[5].result.content[0].text, /candidate/)
  assert.equal(db.pendingAssessments().length, 1)
  assert.equal(db.context(project).length, 1)
  assert.equal(db.delivery.activity()[0].delivered, 2)
  assert.equal(db.insights({ project }).counts.delivered, 2)
  assert.equal(db.insights({ project: '' }).counts.delivered, 0)
})
test('CLI exports approved single-scope memories and imports an atomic pending set', (t) => {
  const { root, project, cwd, db, approve, run } = example(t)
  const body = '金额字段\n\n## Heading\n    code'
  approve(project, body)
  approve(null, 'Other scope')
  const entries = db.delivery.exportEntries(project, 'zh-CN')
  assert.equal(entries.length, 1)
  for (const fmt of ['md', 'json']) {
    const file = join(root, 'notes.' + fmt)
    run(['export', '--cwd', cwd, '--file', file])
    assert.deepEqual(decode(readFileSync(file, 'utf8'), fmt), entries)
    run(['export', '--cwd', cwd, '--file', file], '', 1)
    run(['import', '--cwd', cwd, '--file', file])
  }
  assert.equal(db.pendingAssessments().length, 2)
  assert.throws(() => db.delivery.propose(project, 'import', [...entries, { body: 'no title' }]))
  assert.equal(db.pendingAssessments().length, 2)
  assert.equal(db.delivery.exportEntries(project, 'en').length, 1)
  assert.equal(
    JSON.parse(run(['propose', '--cwd', cwd], JSON.stringify({ title: 'More', body: 'Unit' }))).state,
    'candidate',
  )
})
test('database pair restored to a new directory, damaged snapshots cannot replace live data', (t) => {
  const { root, dir, project, db, approve, run } = example(t)
  const id = approve(project, 'Recover this.')
  const backup = join(root, 'snapshot'),
    target = join(root, 'restored')
  run(['backup', '--to', backup])
  run(['restore', '--from', backup, '--to', dir], '', 1)
  run(['restore', '--from', backup, '--to', target])
  const copy = store(target)
  try {
    assert.equal(copy.context(project)[0].id, id)
  } finally {
    copy.close()
  }
  writeFileSync(join(backup, 'snapshot.json'), '{}')
  run(['restore', '--from', backup, '--to', target + '-bad'], '', 1)
  assert.equal(db.context(project)[0].id, id)
})
test('Kiro identities preserve the legacy key and isolate divergent records until selected', async (t) => {
  const { root, dir, db } = example(t)
  const home = join(root, 'kiro')
  function add(base, entries) {
    mkdirSync(join(base, 'memories'), { recursive: true })
    const raw = new DatabaseSync(join(base, 'memories', 'memories.db'))
    raw.exec('CREATE TABLE memories(id,scopes,title,summary,content,why,how_to_apply,session_id)')
    for (const [id, body] of entries)
      raw
        .prepare('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?)')
        .run(id, '["Global"]', 'Test', '', body, '', '', null)
    raw.close()
  }
  const scan = () => sync({ dir, home: root, paths: { kiro: home }, plugins: [kiro], failFast: true })
  add(home, [['one', 'Original']])
  await scan()
  const first = db.memories(null)[0]
  db.review(null, first.id, 'confirmed')
  add(join(home, 'identities', 'first'), [
    ['one', 'Original'],
    ['two', 'Second'],
  ])
  add(join(home, 'identities', 'second'), [['one', 'Conflict']])
  await scan()
  assert.equal(db.memories(null).length, 3)
  assert.equal(db.pendingAssessments().length, 1)
  assert.deepEqual(db.context(null), [])
  const original = db.memories(null).find((r) => r.id === first.id)
  assert.ok(original.conflict)
  assert.throws(() => db.selectVariant(original.id, null, first.reviewToken))
  db.selectVariant(original.id, null, original.reviewToken)
  await scan()
  assert.equal(db.context(null)[0].id, first.id)
})
