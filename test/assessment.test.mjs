import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sync } from '../apps/start.mjs'
import { store } from '../packages/store/service.mjs'
import { fixtures } from '../plugins/sample/data.mjs'
const project = 'hotel_data'
const sample = {
  verdict: 'rewrite',
  reason: 'Scope and unit are material.',
  variants: {
    'zh-CN': { title: '显示单位', body: '报告延迟时注明毫秒。' },
    en: { title: 'Show the unit', body: 'Report latency in milliseconds.' },
  },
}
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cr-review-'))
  const opts = { dir, demo: true, data: fixtures(), failFast: true }
  await sync(opts)
  const db = store(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const entry = db.pendingAssessments().find((e) => e.project === project)
  return { db, opts, entry }
}
test('assessment is advisory, immutable per version and requires an explicit current choice', async (t) => {
  const { db, opts, entry } = await fixture(t)
  const record = { ...entry, ...sample }
  assert.equal(db.assess([record]), 1)
  assert.throws(() => db.assess([record]))
  assert.equal(db.context(project).length, 0)
  const row = db.memories(project)[0]
  assert.equal(row.body, entry.body)
  assert.equal(row.evidence.length, 2)
  assert.equal(row.state, 'candidate')
  assert.throws(() => db.review(project, row.id, 'confirmed'))
  assert.throws(() => db.review('flight_data', row.id, 'confirmed', row.assessment.stamp, 'rewrite'))
  assert.throws(() => db.review(project, row.id, 'confirmed', 'old', 'rewrite'))
  db.review(project, row.id, 'confirmed', row.assessment.stamp, 'rewrite')
  await sync(opts)
  assert.equal(db.context(project)[0].body, sample.variants['zh-CN'].body)
  assert.equal(db.context(project, 'en')[0].body, sample.variants.en.body)
  assert.throws(() => db.context(project, 'fr'))
  assert.equal(db.context('flight_data').length, 0)
  assert.equal(db.memories(project)[0].body, entry.body)
  opts.data[1].memories[1].revision = 'v2'
  opts.data[1].memories[1].body = 'Updated definition'
  await sync(opts)
  assert.ok(db.pendingAssessments().some((x) => x.body === 'Updated definition'))
  assert.equal(db.memories(project).find((x) => x.body === 'Updated definition').assessment, null)
})
test('batch fails closed on stale source, wrong scope, missing language or unknown decision', async (t) => {
  const { db, entry } = await fixture(t)
  const first = { ...entry, ...sample }
  const other = db.pendingAssessments().find((e) => e.id !== entry.id)
  for (const bad of [
    { project: 'other' },
    { hash: 'other' },
    { variants: { en: sample.variants.en } },
    { verdict: 'approved' },
  ]) {
    assert.throws(() => db.assess([first, { ...other, ...sample, ...bad }]))
    assert.equal(db.memories(project)[0].assessment, null)
  }
  assert.equal(
    db.catalog().reviewSummary.reduce((n, r) => n + r.n, 0),
    3,
  )
})
test('skip and check can be overridden without rewriting, and rejection stays explicit', async (t) => {
  const { db, entry } = await fixture(t)
  const other = db.pendingAssessments().find((e) => e.project === null)
  db.assess([
    { ...entry, verdict: 'skip', reason: 'outdated' },
    { ...other, verdict: 'check', reason: 'verify' },
  ])
  const rows = db.memories(project)
  const stamp = rows[0].assessment.stamp
  assert.throws(() => db.review(project, entry.id, 'confirmed', stamp, 'rewrite'))
  db.review(project, entry.id, 'confirmed', stamp, 'original')
  assert.equal(db.context(project, 'en')[0].body, entry.body)
  db.review(null, other.id, 'rejected', rows[1].assessment.stamp)
  assert.equal(db.memories(null).length, 0)
})

test('batch CLI accepts a streamed result larger than the OS pipe buffer', async (t) => {
  const { db, opts, entry } = await fixture(t)
  const cli = fileURLToPath(new URL('../apps/assess.mjs', import.meta.url))
  const res = spawnSync(process.execPath, [cli, 'apply'], {
    input: ' '.repeat(512 * 1024) + JSON.stringify([{ ...entry, ...sample }]),
    encoding: 'utf8',
    env: { ...process.env, CHATROOTS_DATA_DIR: opts.dir },
  })
  assert.equal(res.status, 0, res.stderr)
  assert.deepEqual(JSON.parse(res.stdout), { assessed: 1 })
  assert.deepEqual(db.memories(project)[0].assessment.variants, sample.variants)
})
