import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sync } from '../apps/start.mjs'
import { fixtures } from '../plugins/sample/data.mjs'
import { store } from '../packages/store/service.mjs'
import { parseReview, prepare } from '../packages/curator/review.mjs'

const hotel = 'hotel_data',
  flight = 'flight_data'
const variants = {
  'zh-CN': { title: '订单条件', body: '仅汇总已支付订单。' },
  en: { title: 'Order criteria', body: 'Include only paid orders.' },
}
const suggestion = {
  verdict: 'rewrite',
  reason: '保留统计条件',
  categories: ['guide', 'constraint'],
  strategy: 'clean',
  variants,
}
const approve = (r) => ({
  id: r.id,
  token: r.reviewToken,
  project: r.project,
  stamp: r.assessment?.stamp,
  choice: r.edit ? 'edit' : r.assessment?.verdict === 'keep' ? 'original' : 'rewrite',
  action: 'confirmed',
})
const edit = (r, extras = {}) => ({
  state: r.state,
  stamp: r.assessment?.stamp,
  token: r.reviewToken,
  categories: ['guide', 'constraint'],
  variants,
  ...extras,
})
const decision = (stage) => ({
  categories: ['decision', 'constraint'],
  decision: { stage, topic: '订单口径', rationale: '只计入已支付订单。' },
})

async function setup(t, customize = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cr-workspace-'))
  const opts = { dir, demo: true, data: fixtures(), failFast: true }
  customize(opts.data)
  await sync(opts)
  const db = store(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  return { db, opts, projectRow: () => db.memories(hotel, 'local')[0] }
}

test('one batch spans projects, keeps counts and rolls back stale, duplicate or mismatched selections', async (t) => {
  const { db, opts } = await setup(t)
  const items = db.pendingAssessments()
  db.assess(
    items.map((item) =>
      item.project
        ? { ...item, ...suggestion }
        : { ...item, verdict: 'keep', reason: '保持原文', categories: ['preference'] },
    ),
  )
  const { selected, rows, runs } = db.report()
  assert.equal(runs[0].done, 3)
  assert.equal(runs[0].phase, 'finished')
  const a = approve(rows.find((r) => r.project === null)),
    b = approve(rows.find((r) => r.project === hotel)),
    c = approve(rows.find((r) => r.project === flight))
  assert.equal(a.choice, 'original')
  for (const bad of [
    a,
    { ...b, token: 'stale' },
    { ...b, stamp: 'old' },
    { ...b, project: null },
    { ...b, id: 'missing' },
  ]) {
    assert.throws(() => db.reviewBatch(selected, [a, bad]))
    assert.equal(db.report(selected).states.candidate, 3)
    assert.equal(db.insights().log.confirmed, undefined)
  }
  assert.throws(() => db.review(hotel, a.id, 'confirmed', a.stamp, 'original'))
  db.reviewBatch(selected, [a, b, { ...c, action: 'rejected' }])
  assert.deepEqual(db.report(selected).states, { confirmed: 2, rejected: 1, candidate: 0, other: 0 })
  assert.deepEqual(db.report(selected).counts, { keep: 1, rewrite: 2 })
  assert.equal(db.report('pending').rows.length, 0)
  assert.equal(db.context(hotel).length, 2)
  assert.deepEqual(
    db.context(flight).map((r) => r.id),
    [a.id],
  )
  await sync(opts)
  assert.equal(db.report().runs.length, 1)
  assert.throws(() => db.reviewBatch(selected, [a]))
})

test('saving an edit keeps the batch, source and tags, invalidates the old choice and waits for human approval', async (t) => {
  const { db, opts, projectRow } = await setup(t)
  const one = db.pendingAssessments().find((r) => r.project === hotel)
  db.assess([{ ...one, ...suggestion }])
  const {
    selected,
    rows: [before],
  } = db.report()
  assert.deepEqual(before.categories, ['guide', 'constraint'])
  for (const extra of [
    { token: 'old' },
    { categories: [] },
    { categories: ['invalid'] },
    { categories: ['decision'] },
    { detach: true },
  ]) {
    assert.throws(() => db.edit(hotel, one.id, edit(before, extra)))
    assert.equal(projectRow().id, one.id)
  }
  const next = db.edit(
    hotel,
    one.id,
    edit(before, { variants: { en: variants.en }, categories: ['fact', 'guide', 'guide'] }),
  )
  await sync(opts)
  const {
    rows: [r],
  } = db.report(selected)
  assert.equal(r.id, next.id)
  assert.deepEqual(r.categories, ['fact', 'guide'])
  assert.equal(r.body, one.body)
  assert.deepEqual(r.evidence, before.evidence)
  assert.ok(!db.pendingAssessments().some((e) => e.id === next.id))
  assert.throws(() => db.reviewBatch(selected, [approve(before)]))
  assert.equal(db.context(hotel).length, 0)
  db.reviewBatch(selected, [approve(r)])
  assert.equal(db.context(hotel)[0].body, variants.en.body)
  assert.equal(db.context(hotel)[0].language, 'en')
  const old = projectRow()
  const later = db.edit(hotel, old.id, edit(old))
  assert.throws(() => db.edit(hotel, old.id, edit(old)))
  assert.equal(db.context(hotel)[0].id, old.id)
  db.review(hotel, later.id, 'rejected')
  assert.equal(db.context(hotel)[0].id, old.id)
  assert.deepEqual(
    db.history(hotel, old.id).map((h) => h.state),
    ['rejected', 'confirmed', 'superseded'],
  )
  assert.throws(() => db.history(flight, old.id))
})

test('decisions require an explicit stage, retain approved history and keep feedback revision specific', async (t) => {
  const { db, projectRow } = await setup(t)
  const ref = projectRow().evidence[0]
  const id = db.note(hotel, ref.session, ref.message, '建议检查支付状态', true)
  db.review(hotel, id, 'confirmed')
  assert.equal(db.insights().decisions[0].stage, 'proposed')
  assert.equal(db.context(hotel).length, 0)
  assert.ok(!db.curator.references(hotel).some((r) => r.id === id))
  assert.throws(() => db.copied(hotel, id))
  let row = db.memories(hotel).find((r) => r.id === id)
  for (const stage of ['adopted', 'verified', 'withdrawn']) {
    const next = db.edit(hotel, row.id, edit(row, decision(stage)))
    assert.equal(db.insights({ project: hotel }).decisions[0].approved, false)
    db.review(hotel, next.id, 'confirmed', undefined, 'edit')
    row = db.memories(hotel).find((r) => r.id === next.id)
    assert.equal(db.insights({ project: flight }).decisions.length, 0)
    assert.equal(db.insights().counts.helpful, 0)
    if (stage === 'withdrawn') break
    assert.equal(db.context(hotel)[0].id, row.id)
    db.copied(hotel, row.id)
    assert.throws(() => db.feedback(flight, row.id, 'helpful'))
    db.feedback(hotel, row.id, 'helpful')
    const { counts } = db.insights({ source: 'manual', days: 7 })
    assert.equal(counts.copies, 1)
    assert.equal(counts.helpful, 1)
    assert.equal(counts.usable, 1)
    db.feedback(hotel, row.id, 'outdated')
    assert.equal(db.insights().counts.helpful, 0)
    db.feedback(hotel, row.id, null)
    assert.equal(db.insights().counts.outdated, 0)
  }
  assert.equal(db.context(hotel).length, 0)
  assert.deepEqual(
    db.insights().decisions.map((d) => d.stage),
    ['withdrawn', 'verified', 'adopted', 'proposed'],
  )
  assert.equal(db.insights().counts.copies, 0)
  assert.throws(() => db.insights({ days: -1 }))
})

test('missing session suspends context, queue and references. A verified independent edit needs a new approval', async (t) => {
  const { db, opts, projectRow } = await setup(t)
  const original = projectRow()
  const ref = original.evidence.find((e) => e.source === 'demo-codex')
  const note = db.note(hotel, ref.session, ref.message, '待确认提议')
  db.review(hotel, original.id, 'confirmed')
  const approved = projectRow()
  const session = opts.data[0].sessions.shift()
  await sync(opts)
  const missing = projectRow()
  assert.equal(missing.missing, true)
  assert.equal(missing.detachable, true)
  assert.deepEqual(
    missing.evidence.find((e) => e.state === 'missing'),
    { state: 'missing' },
  )
  assert.equal(db.context(hotel).length, 0)
  assert.throws(() => db.thread(hotel, ref.session))
  assert.equal(db.insights().counts.broken, 1)
  assert.ok(!db.pendingAssessments().some((r) => r.id === note))
  assert.ok(!db.curator.references(hotel).some((r) => [note, original.id].includes(r.id)))
  assert.throws(() => db.edit(hotel, original.id, edit(approved, { detach: true })))
  const next = db.edit(hotel, missing.id, edit(missing, { detach: true }))
  assert.equal(db.context(hotel).length, 0)
  db.review(hotel, next.id, 'confirmed', undefined, 'edit')
  assert.equal(db.context(hotel)[0].id, next.id)
  assert.equal(projectRow().independent, true)
  assert.equal(projectRow().evidence.length, 0)
  assert.equal(db.history(hotel, next.id).length, 2)
  assert.equal(db.history(hotel, next.id)[1].broken, 1)
  opts.data[0].sessions.unshift(session)
  await sync(opts)
  assert.ok(db.pendingAssessments().some((r) => r.id === note))
  assert.equal(db.context(hotel)[0].id, next.id)
})

test('an unexpectedly empty collector is ambiguous, never a mass deletion or permission to detach', async (t) => {
  const { db, opts, projectRow } = await setup(t)
  const original = projectRow()
  db.review(hotel, original.id, 'confirmed')
  const before = opts.data[0].sessions
  opts.data[0].sessions = []
  const result = await sync(opts)
  assert.equal(result.sources.find((s) => s.id === 'demo-codex').failed, 1)
  assert.equal(db.context(hotel).length, 0)
  assert.equal(projectRow().detachable, false)
  assert.ok(projectRow().broken)
  opts.data[0].sessions = before
  await sync(opts)
  assert.equal(db.context(hotel)[0].id, original.id)
})

test('a project draft missing an identifier in either language requires an extra check', async (t) => {
  const { db } = await setup(t, (data) => {
    data[1].memories[1].body = '仅使用 `orders.paid_at`'
  })
  const one = db.pendingAssessments().find((r) => r.project === hotel)
  const parsed = {
    ...suggestion,
    variants: { ...variants, en: { title: 'Orders', body: 'Use orders.paid_at' } },
  }
  assert.throws(() => db.assess([{ ...one, ...parsed, strategy: 'generalize' }]))
  db.assess([{ ...one, ...parsed }])
  const {
    selected,
    rows: [r],
  } = db.report()
  assert.deepEqual(r.omissions, ['orders.paid_at'])
  assert.throws(() => db.reviewBatch(selected, [approve(r)]))
  db.reviewBatch(selected, [{ ...approve(r), checkedDetails: true }])
  assert.equal(db.context(hotel).length, 1)
})

test('scope policies, multi-label review and keeping originals work with new and old plugins', () => {
  const project = { id: '1', hash: 'h', title: 'Test', body: '订单', project: hotel }
  const global = { ...project, project: null }
  assert.match(prepare(project, []).prompt, /light compression/)
  assert.match(prepare(global, []).prompt, /cross-project/)
  const review = (r, extra) =>
    parseReview(JSON.stringify({ ...suggestion, reason_en: 'Preserve conditions', ...extra }), r, [])
  assert.deepEqual(review(project, {}).categories, ['guide', 'constraint'])
  assert.throws(() => review(project, { strategy: 'generalize' }))
  assert.equal(review(global, { strategy: 'generalize' }).strategy, 'generalize')
  assert.deepEqual(review(global, { categories: undefined, category: 'preference' }).categories, [
    'preference',
  ])
  assert.equal(review(project, { strategy: 'keep', verdict: 'keep', variants: undefined }).verdict, 'keep')
  assert.throws(() => review(project, { categories: ['unknown'] }))
})

test('pre-batch assessments migrate exactly once without changing prior approvals', async (t) => {
  const { opts, db } = await setup(t)
  const cur = db.pendingAssessments()[0]
  db.assess([{ ...cur, ...suggestion }])
  const [entry] = db.report().rows
  db.review(entry.project, entry.id, 'confirmed', entry.assessment.stamp, 'rewrite')
  const raw = new DatabaseSync(join(opts.dir, 'memory.sqlite'))
  raw.exec('DELETE FROM batch_entry; DELETE FROM review_batch;')
  raw.close()
  await sync(opts)
  await sync(opts)
  assert.equal(db.report().runs.length, 1)
  assert.equal(db.report().selected, 'legacy')
  assert.equal(db.report().states.confirmed, 1)
  assert.equal(db.report().rows[0].assessment.stamp, entry.assessment.stamp)
})

test('reassessment atomically archives only the exact pending suggestions and invalidates prior approvals', async (t) => {
  const { db, opts } = await setup(t, (data) => {
    data[1].memories[1].body = 'Keep `orders.paid_at` when checking orders.'
  })
  const queue = db.pendingAssessments()
  db.assess(queue.map((row) => ({ ...row, ...suggestion })))
  const old = db.report()
  const before = old.rows.find((r) => r.project === hotel)
  const global = old.rows.find((r) => r.project === null)
  const air = old.rows.find((r) => r.project === flight)
  db.review(null, global.id, 'confirmed', global.assessment.stamp, 'original')
  const unchanged = db.context(hotel)
  const revised = (r) => ({
    ...queue.find((q) => q.id === r.id),
    stamp: r.assessment.stamp,
    ...suggestion,
    categories: ['fact', 'constraint'],
    strategy: 'translate',
    reason_en: 'Preserve order identifiers.',
    variants: {
      'zh-CN': { title: '范围', body: '核对 orders.paid_at。' },
      en: { title: 'Scope', body: 'Check orders.paid_at.' },
    },
  })
  const one = revised(before)
  for (const invalid of [
    revised(global),
    one,
    { ...revised(air), stamp: 'old' },
    { ...revised(air), hash: 'bad' },
    { ...revised(air), project: hotel },
    { ...revised(air), categories: [] },
    { ...revised(air), verdict: 'conflict', related: before.id, variants: undefined },
  ]) {
    assert.throws(() => db.reassess(old.selected, [one, invalid]))
    assert.equal(db.report().runs.length, 1)
    assert.equal(db.report().archives.length, 0)
    assert.equal(db.memories(hotel)[0].assessment.stamp, before.assessment.stamp)
  }
  assert.throws(() => db.reassess('pending', [one]))
  const result = db.reassess(old.selected, [one, revised(air)])
  assert.equal(result.assessed, 2)
  const batch = db.report()
  assert.equal(result.batch, batch.selected)
  assert.equal(batch.runs[0].provider, 'reassessment')
  assert.equal(batch.rows.length, 2)
  assert.equal(batch.states.candidate, 2)
  const now = batch.rows.find((r) => r.id === before.id)
  assert.equal(now.body, before.body)
  assert.deepEqual(now.evidence, before.evidence)
  assert.deepEqual(now.previous.assessment, before.assessment)
  assert.deepEqual(now.previous.categories, before.categories)
  assert.deepEqual(now.previous.omissions, ['orders.paid_at'])
  assert.deepEqual(now.omissions, [])
  assert.deepEqual(now.categories, ['fact', 'constraint'])
  assert.notEqual(now.assessment.stamp, before.assessment.stamp)
  assert.deepEqual(db.context(hotel), unchanged)
  assert.equal(db.report(old.selected).archives.length, 2)
  assert.equal(db.report(old.selected).states.confirmed, 1)
  assert.equal(db.report('pending').rows.length, 2)
  assert.throws(() => db.reviewBatch(old.selected, [approve(now)]))
  assert.throws(() => db.reviewBatch(result.batch, [approve(before)]))
  assert.throws(() => db.reassess(old.selected, [{ ...one, stamp: now.assessment.stamp }]))
  assert.throws(() => db.review(hotel, before.id, 'confirmed', before.assessment.stamp, 'rewrite'))
  await sync(opts)
  assert.equal(db.report().runs.length, 2)
  const change = db.edit(hotel, now.id, edit(now, { variants: one.variants }))
  const updated = db.report().rows.find((r) => r.id === change.id)
  assert.deepEqual(updated.previous, now.previous)
  assert.throws(() => db.reassess(result.batch, [{ ...one, id: change.id }]))
  db.reviewBatch(result.batch, [approve(updated)])
  assert.equal(db.context(hotel, 'en').find((x) => x.id === change.id).body, one.variants.en.body)
  assert.deepEqual(
    db.report(old.selected).archives.find((r) => r.id === before.id).assessment,
    before.assessment,
  )
})

test('successive re-reviews preserve old verdicts, respect scope and allow comparing an unconfirmed decision', async (t) => {
  const { db, projectRow } = await setup(t)
  const e = projectRow().evidence[0]
  db.note(hotel, e.session, e.message, 'Local alternative')
  const items = db.pendingAssessments().filter((r) => r.project === hotel)
  db.assess(items.map((q) => ({ ...q, reason: '待核对', verdict: 'check' })))
  const previous = db.report()
  const changes = previous.rows.map((r, i) => ({
    ...items.find((q) => q.id === r.id),
    stamp: r.assessment.stamp,
    ...(i
      ? { ...suggestion, categories: ['decision'] }
      : { verdict: 'conflict', related: previous.rows[1].id, reason: '两者条件冲突' }),
    reason_en: 'Compare options.',
  }))
  const second = db.reassess(previous.selected, changes)
  const [conflict, proposal] = db.report().rows
  assert.equal(conflict.assessment.verdict, 'conflict')
  assert.equal(conflict.assessment.related, proposal.id)
  assert.equal(conflict.previous.assessment.verdict, 'check')
  assert.throws(() => db.reviewBatch(second.batch, [approve(conflict)]))
  db.reassess(second.batch, [
    {
      ...items.find((q) => q.id === conflict.id),
      stamp: conflict.assessment.stamp,
      reason: '保留原文',
      reason_en: 'Keep original.',
      verdict: 'keep',
    },
  ])
  assert.equal(db.report().rows[0].previous.assessment.verdict, 'conflict')
  assert.equal(db.report(previous.selected).archives.length, 2)
  assert.equal(db.report(second.batch).archives.length, 1)
  assert.equal(db.insights().counts.approved, 0)
})

test('a missing source blocks reassessment without retiring the existing draft', async (t) => {
  const { db, opts } = await setup(t)
  const q = db.pendingAssessments().find((x) => x.project === hotel)
  db.assess([{ ...q, ...suggestion }])
  const old = db.report()
  opts.data[0].sessions.shift()
  await sync(opts)
  const input = { ...q, ...suggestion, stamp: old.rows[0].assessment.stamp, reason_en: 'Same record.' }
  assert.throws(() => db.reassess(old.selected, [input]))
  assert.equal(db.report().rows[0].assessment.stamp, input.stamp)
  assert.equal(db.report().archives.length, 0)
})
