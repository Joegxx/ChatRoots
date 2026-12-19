import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { store } from '../packages/store/service.mjs'
import { sync } from '../apps/start.mjs'
import { fixtures } from '../plugins/sample/data.mjs'
import { backupLegacy, hashFiles } from '../packages/migration/snapshot.mjs'
import { reviewSession } from '../packages/migration/review.mjs'
import { applyConfirmed } from '../packages/migration/apply.mjs'
import { reviewServer } from '../apps/migrate.mjs'
import { control, spaceDir } from '../packages/spaces/control.mjs'
import { digest } from '../packages/plugin-sdk/ids.mjs'

async function setup(t, modify = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'cr-b1-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source'),
    snapshot = join(root, 'backup'),
    review = join(root, 'review'),
    to = join(root, 'new')
  await sync({ dir: source, demo: true, data: fixtures(), failFast: true })
  const db = store(source)
  try {
    const queue = db.pendingAssessments()
    const suggestion = {
      verdict: 'rewrite',
      reason: '保留口径',
      categories: ['guide', 'constraint'],
      strategy: 'clean',
      variants: {
        'zh-CN': { title: '旧稿', body: '保留订单。' },
        en: { title: 'Original draft', body: 'Keep orders.' },
      },
    }
    db.assess(queue.map((row) => ({ ...row, ...suggestion })))
    const { rows, selected } = db.report()
    const global = rows.find((r) => !r.project)
    db.review(null, global.id, 'confirmed', global.assessment.stamp, 'original')
    db.reassess(
      selected,
      rows
        .filter((r) => r.project)
        .map((r) => ({
          ...queue.find((q) => q.id === r.id),
          ...suggestion,
          stamp: r.assessment.stamp,
          reason_en: 'New suggestion.',
          categories: ['fact', 'constraint'],
          strategy: 'translate',
        })),
    )
  } finally {
    db.close()
  }
  const connection = new DatabaseSync(join(source, 'memory.sqlite'))
  try {
    modify(connection)
  } finally {
    connection.close()
  }
  const hashes = hashFiles(source)
  backupLegacy(source, snapshot)
  assert.deepEqual(hashFiles(snapshot), hashes)
  const policy = { work: { terms: ['酒店'] }, personal: { terms: ['机票', '时区'] } }
  return { opts: { source, snapshot, review, policy }, to, hashes }
}
function confirm(session) {
  const { state } = session.read()
  const changes = Object.fromEntries(
    Object.entries(state.choices)
      .filter(([, s]) => !s)
      .map(([id]) => [id, 'personal']),
  )
  const draft = session.update({ version: state.version, changes, confirm: false })
  return session.update({ version: draft.version, changes: {}, confirm: true })
}
test('B.1 saves a draft, locks decisions, then preserves source, old drafts, approvals and message links in new isolated databases', async (t) => {
  const { opts, to, hashes } = await setup(t)
  const session = reviewSession(opts)
  const { plan, state } = session.read()
  assert.equal(plan.counts.drafts, 2)
  assert.equal(plan.counts.pending, 2)
  assert.equal(plan.counts.approved, 1)
  assert.equal(plan.units.length, 4)
  assert.equal(plan.units.find((u) => u.members.length === 3).target, 'work')
  assert.equal(plan.units.filter((u) => !u.target).length, 1)
  assert.equal(plan.units.find((u) => u.members[0].title.includes('时间边界')).target, 'personal')
  assert.equal(existsSync(join(opts.review, 'decisions.json')), false)
  assert.throws(() => applyConfirmed(opts, to), /not-confirmed/)
  assert.throws(() => session.update({ version: state.version, changes: {}, confirm: true }), /incomplete/)
  assert.throws(() => session.update({ version: state.version, changes: { bogus: 'work' }, confirm: false }))
  const one = plan.units.find((u) => !u.target)
  const draft = session.update({ version: state.version, changes: { [one.id]: 'personal' }, confirm: false })
  assert.deepEqual(reviewSession(opts).read().state, draft)
  assert.throws(() => session.update({ version: state.version, changes: {}, confirm: false }), /stale/)
  assert.throws(() => applyConfirmed(opts, to), /not-confirmed/)
  assert.equal(existsSync(to), false)
  const final = session.update({ version: draft.version, changes: {}, confirm: true })
  assert.equal(final.confirmed, final.version)
  assert.throws(() => session.update({ version: final.version, changes: {}, confirm: false }), /stale/)
  assert.equal(existsSync(to), false)
  assert.throws(() => applyConfirmed(opts, join(opts.source, 'nest')), /independent/)
  assert.deepEqual(applyConfirmed(opts, to), {
    work: { chats: 2, messages: 4, memories: 1, revisions: 1, drafts: 1, links: 2 },
    personal: { chats: 2, messages: 4, memories: 2, revisions: 2, drafts: 1, links: 1 },
  })
  for (const space of ['work', 'personal']) {
    const dir = spaceDir(to, space)
    const db = store(dir)
    try {
      const partial = {
        id: 'demo-studio',
        label: 'Demo',
        issues: {},
        sessions: [{ key: 'incomplete' }],
        memories: [],
        projects: [],
      }
      assert.equal(db.publish(partial), false)
      assert.equal(partial.issues['migration-history-changed'], 1)
      const rows = db.report().rows
      assert.equal(rows.length, 1)
      assert.equal(rows[0].previous.assessment.variants.en.title, 'Original draft')
      assert.equal(rows[0].state, 'candidate')
      assert.equal(rows[0].evidence.length, space === 'work' ? 2 : 1)
      assert.equal(db.context('hotel_data').length, space === 'personal' ? 1 : 0)
    } finally {
      db.close()
    }
    const conn = new DatabaseSync(join(dir, 'sessions.sqlite'), { readOnly: true })
    try {
      const rows = conn.prepare("select id from chat where project='hotel_data'").all()
      assert.equal(rows.length, space === 'work' ? 2 : 1)
      for (const row of rows)
        assert.equal(
          control(to, (r) => r.owner('s-' + digest(row.id))),
          space,
        )
    } finally {
      conn.close()
    }
  }
  assert.throws(() => applyConfirmed(opts, to), /EEXIST/)
  assert.deepEqual(hashFiles(opts.source), hashes)
  assert.deepEqual(hashFiles(opts.snapshot), hashes)
})
test('B.1 joins conflicting variants, flags mixed signals, blocks independent history and rejects stale sources', async (t) => {
  const { opts, to } = await setup(t, (db) =>
    db.exec("INSERT INTO source_variant SELECT id,'same-group',0 FROM memory WHERE project IS NOT NULL"),
  )
  const session = reviewSession(opts)
  const group = session.read().plan.units.find((u) => u.conflicts)
  assert.equal(group.members.length, 5)
  assert.equal(group.reason, 'mixed')
  assert.equal(group.target, 'work')
  const other = reviewSession({ ...opts, review: opts.review + '-second', compare: opts.snapshot })
  assert.ok(other.read().plan.overlap.extraHistory > 0)
  assert.throws(() => confirm(other), /overlap/)
  confirm(session)
  const live = new DatabaseSync(join(opts.source, 'memory.sqlite'))
  live.exec('UPDATE source SET synced=1234')
  live.close()
  assert.throws(() => applyConfirmed(opts, to), /stale/)
  assert.equal(existsSync(to), false)
  const manifest = join(opts.snapshot, 'snapshot.json')
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest)), hashes: {} }))
  assert.throws(() => reviewSession(opts), /snapshot/)
})
test('B.1 loopback server requires its private token and same origin, exposes no apply endpoint', async (t) => {
  const { opts } = await setup(t)
  const { key, server } = reviewServer(opts)
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const headers = { 'x-chatroots': key, 'content-type': 'application/json', origin }
  assert.equal((await fetch(origin + '/api/plan')).status, 403)
  const response = await fetch(origin + '/api/plan', { headers })
  const { state, plan } = await response.json()
  assert.equal(plan.counts.messages, 8)
  assert.ok(!JSON.stringify(plan).includes('Original draft'))
  const body = JSON.stringify({ version: state.version, changes: {}, confirm: false })
  const post = (path, headers) => fetch(origin + '/api/' + path, { headers, method: 'POST', body })
  assert.equal((await post('decisions', { ...headers, origin: 'https://elsewhere.invalid' })).status, 403)
  assert.equal((await post('decisions', headers)).status, 200)
  assert.equal((await post('decisions', headers)).status, 409)
  assert.equal((await post('apply', headers)).status, 404)
})
test('B.1 retains references to missing sessions, decisions, and old cross-memory references without recreating deleted content', async (t) => {
  const { opts, to } = await setup(t, (db) => {
    db.exec(`UPDATE assessment_history SET snapshot=json_set(snapshot,'$.assessment.related',(SELECT id FROM revision WHERE state='confirmed')) WHERE scope='hotel_data';
      UPDATE evidence SET sid='deleted' WHERE source='demo-studio'`)
  })
  const session = reviewSession(opts)
  const { plan } = session.read()
  assert.equal(plan.counts.missing, 1)
  const linked = plan.units.find((u) => u.members.some((m) => m.missing))
  assert.ok(linked.review)
  assert.ok(linked.members.some((m) => m.approved))
  assert.equal(linked.members.filter((m) => m.kind === 'chat').length, 1)
  confirm(session)
  applyConfirmed(opts, to)
  const work = store(spaceDir(to, 'work'))
  try {
    const memory = work.report().rows.find((r) => r.project === 'hotel_data')
    assert.ok(memory.evidence.some((e) => e.state === 'missing'))
    assert.ok(memory.previous.assessment.related)
    assert.equal(memory.previous.assessment.variants.en.title, 'Original draft')
  } finally {
    work.close()
  }
})
test('B.1 blocks approval on a stale database pair and filters the preview by unit', async (t) => {
  const { opts, to } = await setup(t)
  const session = reviewSession(opts)
  const { plan } = session.read()
  const group = plan.units.find((u) => u.members.length === 3)
  assert.equal(session.preview(group.id).length, 3)
  assert.ok(session.preview(group.id).some((p) => p.excerpt.includes('酒店')))
  assert.throws(() => session.preview('not-a-unit'))
  assert.ok(!JSON.stringify(plan).includes('excerpt'))
  const db = new DatabaseSync(join(opts.source, 'sessions.sqlite'))
  db.exec("UPDATE chat SET title='changed'")
  db.close()
  assert.throws(() => confirm(session), /stale/)
  assert.ok(!session.read().state.confirmed)
  assert.equal(existsSync(to), false)
})
