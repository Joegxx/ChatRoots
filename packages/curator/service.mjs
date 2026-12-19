import { randomUUID } from 'node:crypto'
import { plugins } from '../../plugins/curator/index.mjs'
import { endpoint } from '../../plugins/curator/openai.mjs'
import { prepare, parseReview, probe } from './review.mjs'

const check = (ok, code = 'invalid') => {
  if (!ok) throw Error(code)
}
const failures = new Set([
  'cli',
  'output',
  'http',
  'auth',
  'rate',
  'unavailable',
  'large',
  'timeout',
  'stale',
  'network',
])
function validate(data, registry, db) {
  const { provider, scope, auto, limit } = data
  check(registry.has(provider))
  check(scope === '*' || scope === null || db.catalog().projects.some((p) => p.id === scope))
  check(typeof auto === 'boolean' && Number.isInteger(limit) && limit >= 1 && limit <= 100)
  const model = data.model?.trim() || ''
  check(!model || /^[a-zA-Z0-9][a-zA-Z0-9+:/_.@-]{0,149}$/.test(model))
  const baseUrl = provider === 'openai' ? endpoint(data.baseUrl) : ''
  if (provider === 'openai') check(model)
  return { provider, scope, auto, limit, model, baseUrl }
}
export function curator(db, { curators = [], requireConsent = false, timeoutMs = 120000 } = {}) {
  const registry = plugins(curators)
  const saved = db.curator.preferences()
  const initial = { provider: 'codex', model: '', baseUrl: '', scope: null, auto: false, limit: 10 }
  let config = saved || initial,
    version = randomUUID(),
    secret = '',
    closed = false,
    controller
  let job = { phase: 'idle', done: 0, total: 0, counts: {} }
  function queue(from = null) {
    return db.pendingAssessments(from).filter((r) => config.scope === '*' || r.project === config.scope)
  }
  function queueAll() {
    return db.reviewed().filter((r) => config.scope === '*' || r.project === config.scope)
  }
  function status() {
    const sources = new Map()
    for (const { batch, provider, model, started } of queueAll()) {
      if (!sources.has(batch)) sources.set(batch, { batch, provider, model, started, count: 0 })
      sources.get(batch).count++
    }
    return {
      requireConsent,
      batches: [...sources.values()],
      config,
      version,
      hasKey: !!secret,
      job,
      pending: queue().length,
      providers: [...registry.values()].map((p) => ({
        id: p.id,
        label: p.label,
        available: p.available !== false,
      })),
    }
  }
  function save(data) {
    check(!controller && data.version === version)
    const prefs = validate(data.config, registry, db)
    if (requireConsent) {
      prefs.allowModel = data.config.allowModel === true
      check(!prefs.auto || prefs.allowModel)
    }
    const apiKey = data.apiKey || ''
    check(typeof apiKey === 'string' && /^[\x21-\x7e]{0,2048}$/.test(apiKey))
    check(!apiKey || prefs.provider === 'openai')
    const retained = !data.clearKey && config.baseUrl === prefs.baseUrl ? secret : ''
    const next = prefs.provider === 'openai' ? apiKey || retained : ''
    if (config.needsKey && prefs.baseUrl === config.baseUrl && !data.clearKey) check(next, 'auth')
    // No secrets are ever passed to the persistent configuration.
    prefs.needsKey = !!next
    db.curator.configure(prefs)
    secret = next
    config = prefs
    version = randomUUID()
    job = { phase: 'idle', done: 0, total: 0, counts: {} }
    return status()
  }
  async function execute(items, plugin, test, abort) {
    try {
      for (const entry of items) {
        if (closed || abort.aborted) break
        const candidate = test
          ? probe
          : queue(job.from).find(
              (r) =>
                r.id === entry.id &&
                r.hash === entry.hash &&
                r.project === entry.project &&
                r.stamp === entry.stamp,
            )
        if (!candidate) throw Error('stale')
        const peers = test ? [] : db.curator.references(candidate.project)
        const input = prepare(candidate, peers)
        const signal = AbortSignal.any([abort, AbortSignal.timeout(timeoutMs)])
        let raw
        try {
          const call = { prompt: input.prompt, model: config.model, signal }
          if (config.provider === 'openai') Object.assign(call, { baseUrl: config.baseUrl, apiKey: secret })
          raw = await Promise.race([
            plugin.complete(call),
            new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(Error('timeout')), { once: true })
            }),
          ])
        } catch (e) {
          throw Error(signal.aborted ? 'timeout' : failures.has(e?.message) ? e.message : 'network')
        }
        if (closed || abort.aborted) break
        const result = parseReview(raw, candidate, input.peers)
        if (!test) {
          try {
            db.curator.submit(
              { ...result, stamp: candidate.stamp },
              { provider: config.provider, model: config.model, batch: job.batch },
              job.from,
            )
          } catch {
            throw Error('stale')
          }
        }
        job.done++
        job.counts[result.verdict] = (job.counts[result.verdict] || 0) + 1
      }
      job.phase = abort.aborted ? 'cancelled' : 'finished'
    } catch (e) {
      if (abort.aborted) job.phase = 'cancelled'
      else {
        job.phase = 'failed'
        job.error = failures.has(e?.message) ? e.message : 'invalid'
      }
    } finally {
      controller = null
      job.ended = Date.now()
      if (job.batch && !closed) db.curator.end(job.batch, job.phase, job.error)
    }
  }
  function start({ test = false, version: requested, from = null }) {
    check(from === null || (!test && typeof from === 'string' && from.length > 0 && from !== 'pending'))
    check(!controller && !closed && requested === version && typeof test === 'boolean')
    check(!requireConsent || config.allowModel === true)
    validate(config, registry, db)
    const plugin = registry.get(config.provider)
    check(plugin && plugin.available !== false, 'unavailable')
    check(!config.needsKey || secret, 'auth')
    const items = test ? [probe] : queue(from).slice(0, config.limit)
    if (from) check(items.length, 'stale')
    if (!items.length) return status()
    job = { from, phase: 'running', done: 0, total: items.length, started: Date.now(), test, counts: {} }
    if (!test)
      job.batch = db.curator.begin(
        from ? 'reassessment' : config.provider,
        from ? [config.provider, config.model].filter(Boolean).join(' ') : config.model,
        config.scope,
        items.length,
      )
    controller = new AbortController()
    void execute(items, plugin, test, controller.signal)
    return status()
  }
  return {
    status,
    save,
    start,
    busy: () => !!controller,
    afterSync() {
      if (!closed && config.auto && !controller) {
        try {
          start({ version })
        } catch (e) {
          job = {
            phase: 'failed',
            error: e.message === 'auth' ? 'auth' : 'unavailable',
            done: 0,
            total: 0,
            counts: {},
          }
        }
      }
    },
    cancel() {
      controller?.abort()
    },
    close() {
      if (controller && job.batch) db.curator.end(job.batch, 'interrupted')
      closed = true
      controller?.abort()
      secret = ''
    },
  }
}
