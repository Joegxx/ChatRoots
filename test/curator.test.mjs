import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
import { store } from '../packages/store/service.mjs'
import { curator } from '../packages/curator/service.mjs'
import { parseReview, prepare } from '../packages/curator/review.mjs'
import { cliProvider } from '../plugins/curator/cli.mjs'
import { endpoint } from '../plugins/curator/openai.mjs'
import { fixtures } from '../plugins/sample/data.mjs'
import { createApp } from '../apps/server.mjs'
import { sync } from '../apps/start.mjs'

const rewrite = {
  verdict: 'rewrite',
  reason: '可复用的规则',
  reason_en: 'Reusable rule',
  variants: {
    'zh-CN': { title: '订单', body: '使用已支付的订单。' },
    en: { title: 'Orders', body: 'Use paid orders.' },
  },
}
const project = 'hotel_data'
const makeTemp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cr-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}
async function setup(t, complete, timeoutMs) {
  const data = fixtures(),
    dir = makeTemp(t)
  const opts = { dir, demo: true, data }
  await sync(opts)
  const db = store(dir)
  const svc = curator(db, { curators: [{ id: 'sample', label: 'Example', complete }], timeoutMs })
  t.after(() => {
    svc.close()
    db.close()
  })
  const save = (overrides = {}, apiKey = '') =>
    svc.save({
      version: svc.status().version,
      config: {
        ...svc.status().config,
        provider: 'sample',
        scope: project,
        ...overrides,
      },
      apiKey,
    })
  const start = (test = false) => svc.start({ test, version: svc.status().version })
  const done = async () => {
    for (let i = 0; i < 150 && svc.busy(); i++) await pause(10)
    assert.ok(!svc.busy())
    return svc.status().job
  }
  return { db, svc, save, start, done, opts }
}
async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return 'http://127.0.0.1:' + server.address().port
}
test('incremental per version, scoped, no model approval and synthetic connection test', async (t) => {
  const calls = []
  const { db, svc, start, save, done, opts } = await setup(t, async ({ prompt }) => {
    calls.push(prompt)
    return JSON.stringify({ ...rewrite, action: 'confirmed', project: null, adopted: 'rewrite' })
  })
  assert.equal(svc.status().config.auto, false)
  svc.afterSync()
  assert.equal(calls.length, 0)
  const old = svc.status().version
  save({ auto: true })
  assert.throws(() => svc.start({ version: old }))
  start(true)
  assert.equal((await done()).phase, 'finished')
  assert.equal(db.report().runs.length, 0)
  assert.equal(svc.status().pending, 1)
  assert.ok(!calls[0].includes('支付成功'))
  svc.afterSync()
  assert.equal((await done()).done, 1)
  assert.equal(db.report().runs[0].done, 1)
  assert.equal(db.report().runs[0].scope, project)
  assert.ok(calls[1].includes('支付成功'))
  assert.doesNotMatch(calls[1], /机票|标明假设|demo-studio|hotel_data/)
  assert.deepEqual(db.context(project), [])
  const r = db.memories(project)[0]
  assert.equal(r.state, 'candidate')
  assert.equal(r.assessment.adopted, null)
  assert.equal(r.assessment.provider, 'sample')
  assert.equal(svc.status().pending, 0)
  await sync(opts)
  svc.afterSync()
  assert.equal(calls.length, 2)
  db.review(project, r.id, 'confirmed', r.assessment.stamp, 'rewrite')
  assert.equal(db.context(project, 'en')[0].body, rewrite.variants.en.body)
  opts.data[1].memories[1].revision = 'v2'
  opts.data[1].memories[1].body = 'changed rule'
  await sync(opts)
  assert.equal(svc.status().pending, 1)
})
for (const verdict of ['duplicate', 'conflict']) {
  test(verdict + ' must refer to a visible same-scope memory, without merging', async (t) => {
    const { db, save, start, done, opts } = await setup(t, async ({ prompt }) => {
      const data = JSON.parse(prompt.split('\nDATA\n')[1])
      assert.equal(data.references.length, 1)
      assert.doesNotMatch(prompt, /机票|标明假设/)
      return JSON.stringify({ verdict, reason: '对照原文', reason_en: 'Review both', related: 1 })
    })
    save()
    const old = db.memories(project)[0]
    db.review(project, old.id, 'confirmed')
    opts.data[1].memories.push({
      key: 'second',
      revision: 'v1',
      project,
      body: 'Count all orders.',
      evidence: [],
    })
    await sync(opts)
    start()
    assert.equal((await done()).phase, 'finished')
    const match = db.memories(project).find((x) => x.state === 'candidate')
    assert.equal(match.assessment.verdict, verdict)
    assert.equal(match.assessment.related, old.id)
    assert.ok(db.catalog().reviewSummary.some((r) => r.verdict === verdict && r.n === 1))
    assert.throws(() => db.review(project, match.id, 'confirmed', match.assessment.stamp, 'rewrite'))
    assert.equal(db.context(project).length, 1)
    db.review(project, match.id, 'rejected', match.assessment.stamp)
    assert.equal(db.context(project)[0].id, old.id)
  })
}
test('failure is resumable, cancellation and timeouts leave candidates untouched', async (t) => {
  let mode = 'invalid'
  const { db, svc, start, save, done } = await setup(
    t,
    async () => {
      if (mode === 'invalid') return '{"verdict":"approve"}'
      if (mode === 'wait') return new Promise(() => {})
      return JSON.stringify(rewrite)
    },
    70,
  )
  save({ scope: '*', limit: 1 })
  start()
  assert.equal((await done()).error, 'output')
  mode = 'wait'
  start()
  assert.throws(() => start())
  assert.throws(() => save())
  svc.cancel()
  assert.equal((await done()).phase, 'cancelled')
  start()
  assert.equal((await done()).error, 'timeout')
  assert.equal(db.pendingAssessments().length, 3)
  mode = 'ok'
  start()
  assert.equal((await done()).done, 1)
  assert.equal(db.pendingAssessments().length, 2)
  assert.deepEqual(
    db.report().runs.map((r) => [r.phase, r.done]),
    [
      ['finished', 1],
      ['failed', 0],
      ['cancelled', 0],
      ['failed', 0],
    ],
  )
})
test('stale responses cannot replace newer source versions', async (t) => {
  let answer
  const { start, save, done, opts, svc } = await setup(t, () => new Promise((r) => (answer = r)))
  save()
  start()
  opts.data[1].memories[1].revision = 'v2'
  await sync(opts)
  answer(JSON.stringify(rewrite))
  assert.equal((await done()).error, 'stale')
  assert.equal(svc.status().pending, 1)
})
test('validation excludes unsafe endpoints, ungrounded references, brand names, numbers and secret leaks', () => {
  for (const url of [
    'http://bad.example.com',
    'https://a:b@host',
    'https://host/v1?key=xyz',
    'file:///tmp/x',
  ])
    assert.throws(() => endpoint(url))
  const input = { body: 'data ~/private/a foo@example.org', title: 'test', project: null }
  assert.doesNotMatch(prepare(input, []).prompt, /private\/a|example\.org/)
  for (const invalid of [
    { ...rewrite, reason: '泄漏 Bearer abcdefghijk' },
    { ...rewrite, verdict: 'duplicate', related: 1, variants: {} },
    { ...rewrite, variants: { ...rewrite.variants, en: { title: 'Test', body: 'Run Codex' } } },
    { ...rewrite, variants: { ...rewrite.variants, en: { title: 'Test', body: 'Use 25 orders' } } },
    { ...rewrite, variants: {} },
  ])
    assert.throws(() => parseReview(JSON.stringify(invalid), input, []))
})
test('API posts one chat completion, never returns or persists its key and clears it on endpoint change', async (t) => {
  let got
  const base = await listen(
    t,
    createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      got = [req.url, req.headers.authorization, JSON.parse(body)]
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(rewrite) } }] }))
    }),
  )
  const { start, done, save, svc, opts } = await setup(t, () => {})
  const secret = 'unused-test-key-value'
  const cfg = { provider: 'openai', baseUrl: base + '/v1/', model: 'model-1' }
  save(cfg, secret)
  start()
  assert.equal((await done()).phase, 'finished')
  assert.equal(got[0], '/v1/chat/completions')
  assert.equal(got[1], 'Bearer ' + secret)
  assert.equal(got[2].model, 'model-1')
  assert.equal(got[2].messages.length, 1)
  assert.ok(!JSON.stringify(svc.status()).includes(secret))
  assert.ok(!readFileSync(join(opts.dir, 'memory.sqlite')).includes(secret))
  assert.ok(save(cfg).hasKey)
  assert.ok(!save({ ...cfg, baseUrl: base + '/v2' }).hasKey)
})
test('CLI transports send prompts via stdin, keep flags separate and use a fresh directory', async (t) => {
  const dir = makeTemp(t)
  const path = process.env.PATH
  try {
    process.env.PATH = dir + ':' + path
    for (const id of ['claude', 'codex']) {
      writeFileSync(
        join(dir, id),
        '#!/usr/bin/env node\nlet body="";process.stdin.on("data",s=>body+=s).on("end",()=>console.log(JSON.stringify({body,args:process.argv.slice(2),cwd:process.cwd()})))',
        { mode: 0o700 },
      )
      const result = JSON.parse(
        await cliProvider(id).complete({
          model: 'demo',
          prompt: 'private text',
          signal: AbortSignal.timeout(4000),
        }),
      )
      assert.equal(result.body, 'private text')
      assert.ok(!result.args.includes('private text'))
      assert.ok(result.args.includes(id === 'codex' ? '--ephemeral' : '--no-session-persistence'))
      assert.ok(result.args.includes('demo'))
      assert.notEqual(result.cwd, process.cwd())
    }
  } finally {
    process.env.PATH = path
  }
})
test('curator HTTP routes use the workspace key and exact origin, never accept arbitrary commands', async (t) => {
  const opts = { dir: makeTemp(t), demo: true }
  await sync(opts)
  const { key, server } = createApp(opts)
  const origin = await listen(t, server)
  const url = origin + '/api/curator'
  const headers = { 'X-ChatRoots': key, 'Content-Type': 'application/json' }
  assert.equal((await fetch(url)).status, 403)
  const { version, config } = await (await fetch(url, { headers })).json()
  const post = (data, h) =>
    fetch(url + '/settings', { method: 'POST', headers: { ...headers, ...h }, body: JSON.stringify(data) })
  assert.equal((await post({ version, config })).status, 403)
  assert.equal((await post({ version, config: { ...config, provider: '/bin/sh' } }, { origin })).status, 400)
  assert.equal((await post({ version, config: { ...config, model: '--bad-flag' } }, { origin })).status, 400)
  assert.equal((await post({ version, config }, { origin })).status, 200)
})

test('automatic review waits for a new key after restart, never sends an unauthenticated batch', async (t) => {
  let calls = 0
  const baseUrl = await listen(
    t,
    createServer((req, res) => {
      calls++
      res.end('{}')
    }),
  )
  const { db, save, svc, opts } = await setup(t, () => {})
  save({ provider: 'openai', model: 'local', baseUrl, auto: true }, 'temporary')
  svc.close()
  const fresh = curator(db)
  t.after(() => fresh.close())
  assert.equal(fresh.status().hasKey, false)
  fresh.afterSync()
  assert.equal(fresh.status().job.error, 'auth')
  const { config, version } = fresh.status()
  assert.throws(() => fresh.save({ config, version }))
  assert.equal(calls, 0)
  assert.equal(fresh.status().pending, 1)
})
test('HTTP sync triggers one opt-in batch and preserves user approval across subsequent syncs', async (t) => {
  let calls = 0
  const opts = { dir: makeTemp(t), demo: true }
  await sync(opts)
  const { key, server } = createApp({
    ...opts,
    curators: [
      {
        id: 'sample',
        label: 'Example',
        async complete() {
          calls++
          return JSON.stringify(rewrite)
        },
      },
    ],
  })
  const origin = await listen(t, server)
  const headers = { 'X-ChatRoots': key, 'Content-Type': 'application/json', origin }
  const api = async (name, body) => {
    const res = await fetch(origin + '/api/' + name, {
      headers,
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    assert.ok(res.ok)
    return res.json()
  }
  const { version, config } = await api('curator')
  await api('curator/settings', {
    version,
    config: { ...config, provider: 'sample', auto: true, scope: project },
  })
  assert.equal(calls, 0)
  async function refresh() {
    await api('sync', {})
    for (let i = 0; i < 200; i++) {
      if (!(await api('catalog')).status.busy && (await api('curator')).job.phase !== 'running') return
      await pause(20)
    }
    assert.fail('sync timed out')
  }
  await refresh()
  const row = (await api('list?project=' + project)).memories.find((r) => r.assessment)
  assert.equal(row.state, 'candidate')
  assert.equal((await api('context?project=' + project)).length, 0)
  await api('review', {
    project,
    id: row.id,
    action: 'confirmed',
    choice: 'rewrite',
    stamp: row.assessment.stamp,
  })
  await refresh()
  assert.equal((await api('context?project=' + project + '&language=en'))[0].body, rewrite.variants.en.body)
  assert.equal(calls, 1)
})

test('online reassessment preserves previous drafts and resumes only remaining candidates', async (t) => {
  let call = 0
  const { svc, save, db, start, done } = await setup(t, async () => {
    call++
    if (call === 4) throw Error('network')
    return JSON.stringify({ ...rewrite, reason: '更新建议 ' + call })
  })
  const chat = db.sessions(project)[0]
  db.note(project, chat.id, db.thread(project, chat.id)[0].uuid, 'Check amounts')
  save()
  start()
  const first = await done()
  assert.equal(first.done, 2)
  const previous = db.report(first.batch).rows.map((r) => r.assessment.stamp)
  const rerun = () => svc.start({ version: svc.status().version, from: first.batch })
  rerun()
  const partial = await done()
  assert.equal(partial.phase, 'failed')
  assert.equal(partial.done, 1)
  assert.equal(svc.status().batches.find((b) => b.batch === first.batch).count, 1)
  assert.ok(previous.includes(db.report(partial.batch).rows[0].previous.assessment.stamp))
  rerun()
  assert.equal((await done()).done, 1)
  assert.equal(db.report(first.batch).archives.length, 2)
  assert.deepEqual(db.context(project), [])
  assert.throws(rerun)
  assert.equal(call, 5)
})
