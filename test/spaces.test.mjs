import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createApp } from '../apps/server.mjs'
import { sync } from '../apps/start.mjs'
import { probe, instances, spaceInventory } from '../apps/instances.mjs'
import { locations } from '../packages/ingest/scan.mjs'
import { decide } from '../packages/spaces/routing.mjs'
import {
  addInstance,
  initialize,
  spaceDir,
  resolveStore,
  migrationPreview,
} from '../packages/spaces/control.mjs'
import { store } from '../packages/store/service.mjs'

function fixture(t, init = true) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cr-spaces-')))
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const dir = join(home, 'data'),
    paths = locations(home, {}),
    cwd = join(home, 'shared')
  const opts = { dir, paths, home }
  const put = (path, text) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof text === 'string' ? text : JSON.stringify(text))
  }
  mkdirSync(cwd)
  if (init) initialize(dir)
  const open = (space) => {
    const db = store(spaceDir(dir, space))
    t.after(() => db.close())
    return db
  }
  const run = (...args) =>
    spawnSync(process.execPath, ['apps/cli.mjs', ...args], {
      encoding: 'utf8',
      env: { ...process.env, CHATROOTS_DATA_DIR: dir },
    })
  const claude = (id, body, base = paths.claude, folder = cwd) =>
    put(join(base, 'projects/a', id + '.jsonl'), {
      type: 'user',
      message: { content: body },
      cwd: folder,
      sessionId: id,
      uuid: 'm',
    })
  return { home, dir, paths, opts, cwd, open, put, run, claude }
}
function workbuddy(t) {
  const f = fixture(t)
  const { paths, cwd, put } = f
  mkdirSync(paths.workbuddy)
  const db = new DatabaseSync(join(paths.workbuddy, 'workbuddy.db'))
  t.after(() => db.close())
  db.exec(
    'CREATE TABLE sessions(id TEXT,cwd TEXT,deleted_at INTEGER,title TEXT,custom_title TEXT,updated_at INTEGER)',
  )
  const log = (id) => join(paths.workbuddy, 'projects/a', id + '.jsonl')
  for (const [id, body] of [
    ['w', 'WORK_ONLY'],
    ['p', 'PERSONAL_ONLY'],
    ['x', 'UNKNOWN_ONLY'],
  ]) {
    db.prepare('INSERT INTO sessions VALUES(?,?,NULL,?,NULL,?)').run(id, cwd, body, 1000)
    put(
      log(id),
      [
        {
          type: 'message',
          sessionId: id,
          id: 'a',
          role: 'user',
          content: [{ type: 'input_text', text: body }],
        },
        {
          type: 'message',
          sessionId: id,
          id: 'b',
          role: 'assistant',
          content: [
            { type: 'output_text', text: 'answer' },
            { type: 'thinking', text: 'HIDDEN' },
          ],
        },
        { type: 'message', sessionId: id, id: 'c', role: 'system', content: 'HIDDEN' },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n'),
    )
  }
  put(join(cwd, '.workbuddy/memory/MEMORY.md'), 'project fact')
  put(join(cwd, '.workbuddy/memory/2026-01-01.md'), 'DAILY_ONLY')
  put(join(paths.workbuddy, '.mcp.json'), { mcpServers: { server: { command: 'HIDDEN' } } })
  put(join(paths.workbuddy, 'skills/tool/SKILL.md'), '---\nname: tool\n---\nHIDDEN')
  return { ...f, index: db, log }
}
test('shared directory, even one profile, keeps chats, evidence, global inventory and CLI isolated', async (t) => {
  const { opts, dir, open, cwd, run, home } = workbuddy(t)
  const plan = await probe(opts, 'workbuddy')
  assert.doesNotMatch(JSON.stringify(plan), /ONLY|HIDDEN|project fact/)
  const g = plan.groups.find((g) => g.path)
  assert.equal(g.notes, 1)
  assert.equal(g.memories, 1)
  const [w, p] = g.sessions
  decide(dir, plan, { [w.id]: 'work', [p.id]: 'personal', global: 'work' })
  assert.throws(() => decide(dir, plan, { [w.id]: 'personal' }))
  assert.throws(() => resolveStore(spaceDir(dir, 'work')))
  assert.throws(() => resolveStore(dir, '../work'))
  assert.throws(() => resolveStore(dir))
  await assert.rejects(sync(opts))
  for (const space of ['work', 'personal']) {
    await sync({ ...opts, space, failFast: true })
    await sync({ ...opts, space, failFast: true })
    const db = open(space)
    const list = db.sessions(g.id)
    assert.equal(list.length, 1)
    const text = space === 'work' ? 'WORK_ONLY' : 'PERSONAL_ONLY'
    assert.equal(list[0].title, text)
    const messages = db.thread(g.id, list[0].id)
    assert.equal(messages.length, 2)
    assert.equal(db.memories(g.id).length, 0)
    assert.doesNotMatch(JSON.stringify(messages), /HIDDEN/)
    const note = db.note(g.id, list[0].id, messages[0].uuid, text)
    db.review(g.id, note, 'confirmed')
    assert.equal(db.context(g.id)[0].body, text)
    const inv = await spaceInventory(opts, space, null, null)
    assert.equal(inv.items.length, space === 'work' ? 2 : 0)
    assert.doesNotMatch(JSON.stringify(inv), /HIDDEN/)
    const cmd = run('context', '--cwd', cwd, '--space', space)
    assert.equal(cmd.status, 0, cmd.stderr)
    assert.deepEqual(
      JSON.parse(cmd.stdout).items.map((r) => r.body),
      [text],
    )
  }
  assert.notEqual(run('context', '--cwd', cwd).status, 0)
  assert.notEqual(run('backup', '--to', join(home, 'bad')).status, 0)
  const backup = join(home, 'backup'),
    restored = join(home, 'restored')
  assert.equal(run('backup', '--space', 'work', '--to', backup).status, 0)
  assert.equal(run('restore', '--from', backup, '--to', restored).status, 0)
  const restoredPlan = await probe({ ...opts, dir: restored }, 'workbuddy')
  assert.equal(restoredPlan.groups[0].sessions[0].locked, 'work')
  assert.equal(restoredPlan.groups[0].sessions[1].locked, undefined)
  const restoredDb = store(spaceDir(restored, 'work'))
  try {
    assert.deepEqual(
      restoredDb.context(g.id).map((m) => m.body),
      ['WORK_ONLY'],
    )
  } finally {
    restoredDb.close()
  }
  for (const name of ['memory.sqlite', 'sessions.sqlite'])
    assert.doesNotMatch(readFileSync(join(backup, name)).toString(), /PERSONAL_ONLY|UNKNOWN_ONLY|DAILY_ONLY/)
  const damaged = join(home, 'damaged')
  writeFileSync(join(backup, 'memory.sqlite'), 'broken')
  assert.notEqual(run('restore', '--from', backup, '--to', damaged).status, 0)
  assert.throws(() => readFileSync(join(damaged, 'control.sqlite')))
})
test('workbuddy partial scan keeps snapshot, authoritative tombstones invalidate evidence including final session', async (t) => {
  const { opts, dir, open, put, index, log } = workbuddy(t)
  const plan = await probe(opts, 'workbuddy')
  const project = plan.groups[0].id
  decide(dir, plan, { default: 'work' })
  const refresh = () => sync({ ...opts, space: 'work' })
  await refresh()
  const db = open('work')
  const chat = db.sessions(project)[0]
  const id = db.note(project, chat.id, db.thread(project, chat.id)[0].uuid, 'preserve')
  db.review(project, id, 'confirmed')
  assert.equal(db.memories(project).filter((r) => r.kind === 'native').length, 1)
  put(log('w'), '{')
  assert.equal((await refresh()).sources[0].failed, 1)
  assert.equal(db.sessions(project).length, 3)
  assert.deepEqual(db.context(project), [])
  index.exec('UPDATE sessions SET deleted_at=123')
  const removed = await refresh()
  assert.equal(removed.sources[0].failed, 0)
  assert.deepEqual(db.sessions(project), [])
  assert.deepEqual(db.context(project), [])
})
test('two profiles with identical native keys keep independent origins and never collide', async (t) => {
  const { home, paths, opts, dir, claude, open } = fixture(t)
  const other = join(home, 'other')
  claude('same', 'main')
  claude('same', 'second', other)
  const { defaults, version } = await instances(opts)
  const id = addInstance(opts, defaults, { adapter: 'claude', label: 'Other', root: other, version })
  assert.throws(() =>
    addInstance(opts, defaults, { adapter: 'claude', label: 'Copy', root: paths.claude, version: 2 }),
  )
  for (const key of [id, 'claude']) decide(dir, await probe(opts, key), { default: 'work' })
  const data = await sync({ ...opts, space: 'work', failFast: true })
  const rows = open('work').sessions(data.projects[0].id)
  assert.equal(new Set(rows.map((s) => s.id)).size, 2)
  assert.equal(new Set(rows.map((s) => s.source)).size, 2)
  assert.equal((await sync({ ...opts, space: 'personal' })).projects.length, 0)
})
test('preflight does not write to either legacy database', async (t) => {
  const { dir, opts, claude } = fixture(t, false)
  claude('old', 'original')
  await sync({ ...opts, plugins: [(await import('../plugins/claude/index.mjs')).default] })
  const read = () => ['memory.sqlite', 'sessions.sqlite'].map((f) => readFileSync(join(dir, f)))
  const before = read()
  assert.equal(migrationPreview(dir).sessions, 1)
  initialize(dir)
  assert.equal((await sync({ ...opts, space: 'work' })).sources.length, 0)
  assert.deepEqual(read(), before)
})
test('owner endpoints and space sessions require separate credentials, registration does not copy data', async (t) => {
  const { opts, cwd, claude } = fixture(t, false)
  claude('same', 'SENSITIVE')
  const { key, server } = createApp(opts)
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const call = (name, token, space, body) =>
    fetch(origin + '/api/' + name, {
      headers: {
        origin,
        'X-ChatRoots': token,
        'Content-Type': 'application/json',
        ...(space ? { 'X-ChatRoots-Space': space } : {}),
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
  const manage = async (body) => {
    const response = await call('manage', key, null, body)
    assert.equal(response.status, 200)
    return response.json()
  }
  const w = (await manage({ action: 'open', space: 'work' })).token
  const p = (await manage({ action: 'open', space: 'personal' })).token
  assert.notEqual(w, p)
  assert.equal((await call('catalog', w, 'personal')).status, 403)
  assert.equal((await call('catalog', key)).status, 403)
  assert.equal((await call('manage', p, 'personal', { action: 'list' })).status, 403)
  await manage({ action: 'pin', root: cwd, targets: ['work', 'personal'] })
  const preview = await manage({ action: 'preview', id: 'claude' })
  assert.doesNotMatch(JSON.stringify(preview), /SENSITIVE/)
  await manage({ action: 'assign', nonce: preview.nonce, id: 'claude', changes: { default: 'work' } })
  await sync({ ...opts, space: 'work' })
  for (const [token, space, count] of [
    [w, 'work', 1],
    [p, 'personal', 0],
  ]) {
    const catalog = await (await call('catalog', token, space)).json()
    assert.equal(catalog.projects.length, 1)
    assert.equal(catalog.projects[0].chats, count)
    assert.equal(catalog.sources.length, count)
  }
})
test('explicit nested rules override an ancestor and project registration grants no inventory', async (t) => {
  const { opts, dir, cwd, claude, put } = fixture(t)
  const sub = join(cwd, 'child'),
    other = join(cwd, 'other')
  mkdirSync(sub)
  mkdirSync(other)
  claude('root', 'root')
  claude('sub', 'private', undefined, sub)
  claude('other', 'included', undefined, other)
  put(join(cwd, '.mcp.json'), { mcpServers: { internal: { command: 'HIDDEN' } } })
  const plan = await probe(opts, 'claude')
  const root = plan.groups.find((g) => g.path === '~/shared').id
  const child = plan.groups.find((g) => g.path === '~/shared/child').id
  decide(dir, plan, { [root]: 'work', ['tree-' + root]: 'work', [child]: 'personal' })
  const work = await sync({ ...opts, space: 'work' })
  const personal = await sync({ ...opts, space: 'personal' })
  assert.deepEqual(work.projects.map((p) => p.path).sort(), ['~/shared', '~/shared/other'])
  assert.deepEqual(
    personal.projects.map((p) => p.path),
    ['~/shared/child'],
  )
  assert.equal((await spaceInventory(opts, 'personal', root, cwd)).items.length, 0)
  assert.equal((await spaceInventory(opts, 'work', root, cwd)).items.length, 1)
})
test('same project, separate global and project content through MCP, hooks and model consent', async (t) => {
  const { dir, opts, open, cwd, claude } = fixture(t)
  claude('a', 'first')
  claude('b', 'second')
  const plan = await probe(opts, 'claude')
  const [a, b] = plan.groups[0].sessions
  decide(dir, plan, { [a.id]: 'work', [b.id]: 'personal' })
  const { curator } = await import('../packages/curator/service.mjs')
  for (const space of ['work', 'personal']) {
    const { projects } = await sync({ ...opts, space })
    const db = open(space)
    const svc = curator(db, { requireConsent: true })
    const { config, version } = svc.status()
    assert.throws(() => svc.start({ version, test: true }))
    assert.throws(() => svc.save({ config: { ...config, auto: true }, version }))
    if (space === 'work') svc.save({ config: { ...config, allowModel: true }, version })
    assert.equal(!!svc.status().config.allowModel, space === 'work')
    svc.close()
    for (const scope of [null, projects[0].id]) {
      const [id] = db.delivery.propose(scope, 'cli', [{ title: 'unique', body: space + '_unique' }])
      db.review(scope, id, 'confirmed')
    }
  }
  for (const space of ['work', 'personal']) {
    const send = (cmd, input) =>
      spawnSync(process.execPath, ['apps/cli.mjs', cmd, '--space', space, '--cwd', cwd], {
        encoding: 'utf8',
        input,
        env: { ...process.env, CHATROOTS_DATA_DIR: dir },
      })
    const hook = send('hook', JSON.stringify({ hook_event_name: 'SessionStart', cwd }))
    const mcp = send(
      'mcp',
      [
        { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        { method: 'notifications/initialized' },
        { id: 2, method: 'tools/call', params: { name: 'chatroots_search', arguments: {} } },
        {
          id: 3,
          method: 'tools/call',
          params: { name: 'chatroots_search', arguments: { space: 'personal' } },
        },
      ]
        .map((row) => JSON.stringify({ jsonrpc: '2.0', ...row }))
        .join('\n') + '\n',
    )
    for (const r of [hook, mcp]) {
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout.split(space + '_unique').length, 3)
      assert.ok(!r.stdout.includes((space === 'work' ? 'personal' : 'work') + '_unique'))
    }
    assert.match(mcp.stdout, /-32602/)
  }
})
test('an account change cannot reuse WorkBuddy routing or expose new messages under old permissions', async (t) => {
  const { index, opts, dir, log, put, open } = workbuddy(t)
  index.exec("ALTER TABLE sessions ADD COLUMN user_id TEXT; UPDATE sessions SET user_id='account-1'")
  const preview = await probe(opts, 'workbuddy')
  assert.doesNotMatch(JSON.stringify(preview), /account-1/)
  decide(dir, preview, { default: 'work' })
  await sync({ ...opts, space: 'work' })
  index.exec("UPDATE sessions SET user_id='account-2'")
  put(log('w'), {
    type: 'message',
    role: 'user',
    id: 'foreign',
    sessionId: 'w',
    content: 'SECOND_ACCOUNT_PRIVATE',
  })
  const data = await sync({ ...opts, space: 'work' })
  assert.equal(data.sources[0].failed, 1)
  const db = open('work')
  for (const s of db.sessions(data.projects[0].id))
    assert.doesNotMatch(JSON.stringify(db.thread(data.projects[0].id, s.id)), /SECOND_ACCOUNT_PRIVATE/)
  assert.deepEqual((await spaceInventory(opts, 'work', null, null)).items, [])
})

test('legacy activation needs confirmation and retires unscoped routes without copying history', async (t) => {
  const { opts, claude, dir } = fixture(t, false)
  claude('legacy', 'legacy chat')
  await sync({ ...opts, plugins: [(await import('../plugins/claude/index.mjs')).default] })
  const { server, key } = createApp(opts)
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const headers = { origin, 'X-ChatRoots': key, 'Content-Type': 'application/json' }
  const command = (body) =>
    fetch(origin + '/api/manage', { headers, method: 'POST', body: JSON.stringify(body) })
  assert.equal((await fetch(origin + '/api/catalog', { headers })).status, 200)
  assert.equal((await command({ action: 'activate' })).status, 400)
  assert.equal((await (await command({ action: 'preflight' })).json()).sessions, 1)
  assert.equal((await command({ action: 'activate', confirm: true })).status, 200)
  assert.equal((await fetch(origin + '/api/catalog', { headers })).status, 403)
  for (const space of ['work', 'personal']) {
    const { token } = await (await command({ action: 'open', space })).json()
    const catalog = await (
      await fetch(origin + '/api/catalog', {
        headers: { ...headers, 'X-ChatRoots': token, 'X-ChatRoots-Space': space },
      })
    ).json()
    assert.deepEqual(catalog.projects, [])
  }
  assert.equal(migrationPreview(dir).sessions, 1)
})

test('a shared project file does not get published twice through different adapters', async (t) => {
  const { opts, dir, paths, cwd, put, open } = fixture(t)
  put(join(cwd, 'AGENTS.md'), 'unique file marker')
  put(
    join(paths.codex, 'sessions', 'a.jsonl'),
    [
      { type: 'session_meta', payload: { id: 'c1', cwd } },
      {
        type: 'response_item',
        payload: { id: 'u', type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a' }] },
      },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n'),
  )
  mkdirSync(paths.opencode, { recursive: true })
  const db = new DatabaseSync(join(paths.opencode, 'opencode.db'))
  db.exec(`CREATE TABLE session(id TEXT,directory TEXT,title TEXT,time_updated INT);
  CREATE TABLE message(id TEXT,session_id TEXT,time_created INT,data TEXT);
  CREATE TABLE part(id TEXT,message_id TEXT,session_id TEXT,time_created INT,data TEXT);
  INSERT INTO message VALUES('m','s',1,'{"role":"user"}');
  INSERT INTO part VALUES('p','m','s',1,'{"type":"text","text":"question"}');`)
  db.prepare('INSERT INTO session VALUES(?,?,?,?)').run('s', cwd, 'two', 2)
  db.close()
  decide(dir, await probe(opts, 'codex'), { default: 'work' })
  decide(dir, await probe(opts, 'opencode'), { default: 'personal' })
  for (const space of ['work', 'personal']) {
    const catalog = await sync({ ...opts, space, failFast: true })
    const rows = open(space).memories(catalog.projects[0].id)
    assert.equal(rows.filter((r) => r.body === 'unique file marker').length, space === 'work' ? 1 : 0)
  }
})
