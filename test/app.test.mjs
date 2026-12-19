import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtures } from '../plugins/sample/data.mjs'
import { sync } from '../apps/start.mjs'
import { store } from '../packages/store/service.mjs'
import { createApp } from '../apps/server.mjs'

const hotel = 'hotel_data',
  air = 'flight_data'
async function prepare(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cr-test-'))
  const data = fixtures()
  const opts = { dir, demo: true, data, failFast: true }
  await sync(opts)
  const db = store(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const [r, g] = db.memories(hotel)
  return { db, opts, r, g, data }
}
test('scope is exact even with underscore, no cross-project review', async (t) => {
  const { db, r } = await prepare(t)
  for (const p of ['hotelAdata', '%', null, '']) assert.throws(() => db.sessions(p))
  assert.throws(() => db.review(air, r.id, 'confirmed'))
  assert.equal(
    db.memories(air).find((t) => t.id === r.id),
    undefined,
  )
})
test('two sources support one revision, replay stays idempotent', async (t) => {
  const { db, r, opts } = await prepare(t)
  await sync(opts)
  assert.equal(db.memories(hotel).length, 2)
  assert.equal(new Set(r.evidence.map((e) => e.session)).size, 2)
  for (const e of r.evidence) assert.ok(db.thread(hotel, e.session).some((m) => m.uuid === e.message))
  assert.equal(db.context(hotel).length, 0)
})
test('one winner in review, global visibility, project filtering', async (t) => {
  const { db, r, g } = await prepare(t)
  db.review(hotel, r.id, 'confirmed')
  assert.throws(() => db.review(hotel, r.id, 'rejected'))
  db.review(null, g.id, 'confirmed')
  assert.deepEqual(
    db.context(air).map((r) => r.id),
    [g.id],
  )
  assert.equal(db.context(hotel).length, 2)
})
test('historical insertion, forced refresh and restart preserve original evidence', async (t) => {
  const { db, r, data, opts } = await prepare(t)
  db.review(hotel, r.id, 'confirmed')
  data[0].sessions[0].messages.unshift({ id: 'late', role: 'user', text: '早先的消息' })
  await sync({ ...opts, force: true })
  const other = store(opts.dir)
  try {
    assert.equal(other.context(hotel).length, 1)
    assert.deepEqual(other.memories(hotel)[0].evidence, r.evidence)
  } finally {
    other.close()
  }
})
test('same native ID with changed text invalidates a citation after refresh', async (t) => {
  const { db, r, opts, data } = await prepare(t)
  db.review(hotel, r.id, 'confirmed')
  data[0].sessions[0].messages.at(-1).text = '替换了旧观点'
  await sync(opts)
  assert.equal(db.context(hotel).length, 0)
  assert.ok(db.memories(hotel)[0].evidence.some((e) => e.state === 'changed'))
})
test('new revision needs approval, a conflicting version cannot overwrite it', async (t) => {
  const { db, r, opts, data } = await prepare(t)
  db.review(hotel, r.id, 'confirmed')
  const native = data[1].memories[1]
  native.revision = 'v2'
  native.body = '新版候选'
  await sync(opts)
  const next = db.memories(hotel).find((m) => m.body === native.body)
  assert.equal(db.context(hotel)[0].id, r.id)
  native.body = 'same version modified'
  await assert.rejects(sync(opts))
  assert.equal(db.context(hotel).length, 0)
  native.body = '新版候选'
  await sync(opts)
  db.review(hotel, next.id, 'confirmed')
  assert.equal(db.context(hotel)[0].id, next.id)
  assert.equal(db.context(hotel).length, 1)
})
test('manual note and new evidence are scope checked and survive a rescan', async (t) => {
  const { db, r, opts } = await prepare(t)
  const [a, b] = r.evidence
  assert.throws(() => db.note(air, a.session, a.message, 'wrong scope'))
  const id = db.note(hotel, a.session, a.message, '人工提取')
  db.link(hotel, id, b.session, b.message)
  assert.throws(() => db.link(air, id, b.session, b.message))
  await sync(opts)
  assert.equal(db.memories(hotel).find((m) => m.id === id).evidence.length, 2)
  db.review(hotel, id, 'rejected')
  assert.ok(!db.memories(hotel).some((m) => m.id === id))
})
test('loopback API needs startup secret and same origin, never puts the secret in HTML', async (t) => {
  const { opts } = await prepare(t)
  const { server, key } = createApp(opts)
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    const path = base + '/api/list?project=' + air
    const html = await (await fetch(base)).text()
    assert.equal(html.includes(key), false)
    const headers = { 'X-ChatRoots': key }
    assert.equal((await fetch(path)).status, 403)
    assert.equal((await fetch(path, { headers: { ...headers, Origin: 'https://example.org' } })).status, 403)
    const result = await (await fetch(path, { headers })).json()
    assert.equal(result.sessions.length, 1)
    assert.equal(result.memories.length, 2)
    assert.equal((await fetch(base + '/api/context?project=%25', { headers })).status, 400)
    const candidate = result.memories.find((m) => m.project === air)
    const params = {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ id: candidate.id, project: air, action: 'confirmed' }),
    }
    assert.equal((await fetch(base + '/api/review', params)).status, 200)
  } finally {
    server.close()
  }
})
