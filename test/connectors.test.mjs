import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { sync } from '../apps/start.mjs'
import { locations } from '../packages/ingest/scan.mjs'
import { store } from '../packages/store/service.mjs'
const rows = (a) => a.map((r) => JSON.stringify(r)).join('\n') + '\n'
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'chatroots-input-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'data'),
    cwd = join(home, 'sample'),
    paths = locations(home, {})
  const opts = { dir, home, paths, failFast: true }
  mkdirSync(cwd)
  const write = (file, text) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  const db = (file, callback) => {
    mkdirSync(dirname(file), { recursive: true })
    const db = new DatabaseSync(file)
    try {
      callback(db)
    } finally {
      db.close()
    }
  }
  write(join(cwd, 'AGENTS.md'), 'Project preferences')
  const a = join(paths.codex, 'sessions/2026/10/01/rollout-unit.jsonl.zst')
  const cdx = [
    { type: 'session_meta', payload: { id: 'one', cwd } },
    { type: 'event_msg', payload: { type: 'user_message', message: '问题' } },
    {
      type: 'response_item',
      payload: { id: 'u', type: 'message', role: 'user', content: [{ type: 'input_text', text: '问题' }] },
    },
    {
      type: 'response_item',
      payload: {
        id: 'a',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '统一口径' }],
      },
    },
  ]
  write(a, zstdCompressSync(Buffer.from(rows(cdx))))
  db(join(paths.codex, 'memories_1.sqlite'), (db) => {
    db.exec(
      "CREATE TABLE stage1_outputs(thread_id,raw_memory,rollout_summary); INSERT INTO stage1_outputs VALUES('one','偏好','')",
    )
  })
  const claude = join(paths.claude, 'projects/project')
  write(
    join(claude, 'one.jsonl'),
    rows([
      { sessionId: 'one', type: 'user', uuid: '1', cwd, message: { content: 'Claude question' } },
      {
        sessionId: 'one',
        type: 'assistant',
        uuid: '2',
        cwd,
        message: {
          content: [
            { type: 'thinking', thinking: 'excluded' },
            { type: 'text', text: 'Claude reply' },
          ],
        },
      },
    ]),
  )
  write(join(claude, 'memory/working.md'), '记忆原文')
  write(join(paths.openconfig, 'AGENTS.md'), '全局规则')
  db(join(paths.opencode, 'opencode.db'), (db) => {
    db.exec(
      'CREATE TABLE session(id,title,directory,time_updated);CREATE TABLE message(id,session_id,data,time_created);CREATE TABLE part(id,message_id,session_id,data,time_created)',
    )
    db.prepare('INSERT INTO session VALUES(?,?,?,?)').run('one', 'OpenCode', cwd, 1)
    db.prepare('INSERT INTO message VALUES(?,?,?,?)').run('q', 'one', JSON.stringify({ role: 'user' }), 1)
    const add = db.prepare('INSERT INTO part VALUES(?,?,?,?,?)')
    add.run('1', 'q', 'one', JSON.stringify({ type: 'tool', text: 'excluded' }), 0)
    add.run('2', 'q', 'one', JSON.stringify({ type: 'text', text: '中文检索' }), 1)
  })
  const kiro = join(paths.kiro, 'sessions/work/one')
  write(join(kiro, 'session.json'), JSON.stringify({ id: 'one', title: 'Kiro', workspacePaths: [cwd] }))
  write(
    join(kiro, 'messages.jsonl'),
    rows([
      { id: '1', payload: { type: 'user', content: 'Kiro question' } },
      { id: '2', payload: { type: 'assistant', content: 'API_KEY=some_private_test_key' } },
      { id: '3', payload: { type: 'tool_result', content: 'excluded' } },
    ]),
  )
  db(join(paths.kiro, 'memories/memories.db'), (db) => {
    db.exec('CREATE TABLE memories(id,scopes,title,summary,content,why,how_to_apply,session_id)')
    const add = db.prepare('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?)')
    for (const [id, scope] of [
      ['1', 'repo:demo'],
      ['2', 'Global'],
    ])
      add.run(id, JSON.stringify([scope]), 'title', null, 'body', null, null, 'one')
  })
  return { opts, kiro, a, claude, write }
}
test('four formats share a project, source-specific keys, roles, memory scopes, rules and secret masking', async (t) => {
  const { opts, a } = fixture(t)
  const original = readFileSync(a)
  const c = await sync(opts)
  assert.equal(c.projects.length, 1)
  const project = c.projects[0].id
  const db = store(opts.dir)
  t.after(() => db.close())
  const sessions = db.sessions(project)
  assert.equal(new Set(sessions.map((s) => s.id)).size, 4)
  assert.equal(db.sessions(project, '中文检索', 'opencode').length, 1)
  const texts = sessions.flatMap((s) => db.thread(project, s.id)).map((m) => m.text)
  assert.equal(texts.length, 7)
  assert.equal(texts.filter((v) => v === '问题').length, 1)
  assert.ok(!texts.join('').includes('excluded'))
  assert.ok(!texts.join('').includes('some_private_test_key'))
  assert.deepEqual(readFileSync(a), original)
  const mem = db.memories(project)
  assert.equal(mem.filter((m) => m.kind === 'native').length, 4)
  assert.equal(mem.filter((m) => m.kind === 'instruction').length, 3)
  assert.equal(mem.filter((m) => m.evidence[0]?.state === 'resolved').length, 3)
  assert.equal(db.memories(null).filter((m) => m.kind === 'native').length, 1)
  assert.equal(db.context(project).length, 0)
  assert.throws(() => db.review(project, mem.find((m) => m.kind === 'instruction').id, 'confirmed'))
  const log = []
  await sync(opts, (e) => log.push(e))
  assert.equal(log.find((r) => r.id === 'kiro' && r.ok).reused, 1)
  assert.equal(db.memories(project).length, mem.length)
})
test('partial snapshot retains last good sessions, force reconciliation and memory removal', async (t) => {
  const { opts, kiro, claude, write } = fixture(t)
  const c = await sync(opts)
  const project = c.projects[0].id,
    db = store(opts.dir)
  t.after(() => db.close())
  const file = join(kiro, 'messages.jsonl')
  const original = readFileSync(file)
  write(file, '{"truncated":')
  const failed = await sync(opts)
  assert.ok(failed.sources.find((s) => s.id === 'kiro').failed)
  assert.equal(db.sessions(project).length, 4)
  write(file, original)
  const m = db.memories(project).find((m) => m.source_id === 'claude')
  db.review(project, m.id, 'confirmed')
  renameSync(join(claude, 'memory/working.md'), join(claude, 'working.txt'))
  await sync({ ...opts, force: true })
  assert.equal(db.context(project).length, 0)
  assert.equal(db.sessions(project).length, 4)
})
test('explicit project binding survives rescan and is reversible without approval carryover', async (t) => {
  const { opts, write } = fixture(t)
  write(join(opts.paths.claude, 'projects/offline/memory/summary.md'), 'Pending evidence')
  const { projects } = await sync(opts)
  const target = projects.find((p) => p.path).id
  const origin = projects.find((p) => !p.path).id
  const db = store(opts.dir)
  t.after(() => db.close())
  const memo = db.memories(origin, 'local')[0]
  assert.equal(memo.eligible, false)
  const entry = db.pendingAssessments().find((e) => e.id === memo.id)
  db.assess([
    {
      ...entry,
      verdict: 'rewrite',
      reason: 'Reusable evidence rule',
      variants: {
        'zh-CN': { title: '核对来源', body: '先核对来源。' },
        en: { title: 'Check source', body: 'Verify the source first.' },
      },
    },
  ])
  const old = db.memories(origin, 'local')[0].assessment.stamp
  assert.throws(() => db.bind(origin, ''))
  assert.throws(() => db.bind(target, origin))
  db.bind(origin, target)
  assert.ok(db.memories(target).some((m) => m.id === memo.id))
  assert.equal(db.memories(origin, 'local').length, 0)
  const draft = db.memories(target).find((m) => m.id === memo.id).assessment
  assert.notEqual(draft.stamp, old)
  assert.equal(draft.adopted, null)
  assert.throws(() => db.review(target, memo.id, 'confirmed', old, 'rewrite'))
  db.review(target, memo.id, 'confirmed', draft.stamp, 'rewrite')
  assert.equal(db.context(target, 'en').find((m) => m.id === memo.id).body, 'Verify the source first.')
  await sync(opts)
  assert.ok(db.context(target).some((m) => m.id === memo.id))
  db.bind(origin, null)
  assert.ok(!db.context(target).some((m) => m.id === memo.id))
  db.bind(origin, target)
  const rebound = db.memories(target).find((m) => m.id === memo.id)
  assert.equal(rebound.state, 'candidate')
  assert.equal(rebound.assessment, null)
})

test('releasing a project binding archives local decisions without copying them into the next project', async (t) => {
  const { opts, write } = fixture(t)
  write(join(opts.paths.claude, 'projects/offline/memory/summary.md'), 'Pending evidence')
  const { projects } = await sync(opts)
  const target = projects.find((p) => p.path).id
  const origin = projects.find((p) => !p.path).id
  const db = store(opts.dir)
  t.after(() => db.close())
  const memo = db.memories(origin, 'local')[0]
  db.bind(origin, target)
  const row = db.memories(target).find((r) => r.id === memo.id)
  const change = db.edit(target, row.id, {
    token: row.reviewToken,
    state: row.state,
    categories: ['guide', 'decision'],
    variants: { en: { title: 'Project choice', body: 'Only in project one.' } },
    decision: { topic: 'Guidance', stage: 'adopted' },
  })
  db.review(target, change.id, 'confirmed', undefined, 'edit')
  assert.ok(db.context(target).some((e) => e.id === change.id))
  db.bind(origin, null)
  const reverted = db.memories(origin)[0]
  assert.equal(reverted.id, memo.id)
  assert.equal(reverted.state, 'candidate')
  assert.equal(reverted.edit, null)
  assert.equal(db.insights({ project: origin }).decisions.length, 0)
  assert.ok(!db.history(origin, reverted.id).some((r) => r.id === change.id))
  assert.ok(db.pendingAssessments().some((r) => r.id === reverted.id))
  db.bind(origin, target)
  assert.ok(db.history(target, reverted.id).some((r) => r.id === change.id && r.state === 'superseded'))
  assert.ok(!db.context(target).some((e) => e.id === change.id))
})
