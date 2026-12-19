import { spaceManager } from './spaces.mjs'
import { controlled, spaceDir, spaces } from '../packages/spaces/control.mjs'
import { spaceInventory } from './instances.mjs'
import { curator } from '../packages/curator/service.mjs'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { inventory } from '../packages/ingest/inventory.mjs'
import { exampleInventory } from '../plugins/sample/inventory.mjs'
import { homedir } from 'node:os'
import { canonical } from '../packages/ingest/read.mjs'
import { extendInventory } from './extension.mjs'
import { config } from './start.mjs'
import { store } from '../packages/store/service.mjs'

export function createApp(options) {
  const key = randomBytes(32).toString('base64url')
  const { curators, brandIcon, ...syncOptions } = options
  const page = (name) => readFileSync(new URL('./web/' + name, import.meta.url), 'utf8')
  const assets = new Map([
    ['/', ['text/html', page('index.html')]],
    ['/brand.svg', ['image/svg+xml', brandIcon ?? page('brand.svg')]],
    ['/style.css', ['text/css', page('style.css')]],
    ['/spaces.js', ['text/javascript', page('spaces.js')]],
    ['/admin.js', ['text/javascript', page('admin.js')]],
    ['/i18n.js', ['text/javascript', page('i18n.js')]],
    ['/curator.js', ['text/javascript', page('curator.js')]],
    ['/insights.js', ['text/javascript', page('insights.js')]],
    ['/delivery.js', ['text/javascript', page('delivery.js')]],
    ['/report.js', ['text/javascript', page('report.js')]],
    ['/editor.js', ['text/javascript', page('editor.js')]],
    ['/ui.js', ['text/javascript', page('ui.js')]],
  ])
  const contexts = new Map()
  const busy = () => [...contexts.values()].some((c) => c.status.busy || c.reviewer.busy())
  function runtime(space) {
    if (contexts.has(space)) return contexts.get(space)
    const db = store(space ? spaceDir(options.dir, space) : options.dir)
    const reviewer = curator(db, { curators, requireConsent: !!space })
    let status = { busy: false },
      worker
    const refresh = (force = false) => {
      if (busy() || !!space !== controlled(options.dir)) return
      status = { busy: true }
      worker = new Worker(new URL('./sync.mjs', import.meta.url), {
        workerData: { ...syncOptions, space, force },
      })
      worker.on('message', (r) => {
        status.source = r.id
      })
      worker.on('error', () => {
        status.error = true
      })
      worker.on('exit', (code) => {
        status = { busy: false, error: !!code || !!status.error }
        if (!status.error) reviewer.afterSync()
      })
    }
    const context = {
      db,
      reviewer,
      get status() {
        return status
      },
      refresh,
      key: space ? randomBytes(32).toString('base64url') : key,
    }
    contexts.set(space, context)
    return context
  }
  const manage = spaceManager(syncOptions, runtime, busy)
  if (!controlled(options.dir)) runtime(undefined)
  const server = createServer(async (req, res) => {
    const finish = (code, value, type = 'application/json') => {
      res.writeHead(code, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      })
      res.end(type === 'application/json' ? JSON.stringify(value) : value)
    }
    const host = '127.0.0.1:' + server.address().port
    const origin = 'http://' + host
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      return finish(403, { error: 'origin' })
    try {
      const url = new URL(req.url, origin),
        path = url.pathname
      const asset = assets.get(path)
      if (asset && req.method === 'GET') return finish(200, asset[1], asset[0])
      const auth = req.headers['x-chatroots']
      if (path === '/api/manage') {
        if (
          auth !== key ||
          req.method !== 'POST' ||
          req.headers.origin !== origin ||
          req.headers['content-type'] !== 'application/json'
        )
          return finish(403, { error: 'token' })
        const parts = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 1048576) return finish(413, { error: 'size' })
          parts.push(chunk)
        }
        return finish(200, await manage(JSON.parse(Buffer.concat(parts).toString())))
      }
      const space = req.headers['x-chatroots-space']
      if (controlled(options.dir) ? !spaces.includes(space) : space !== undefined)
        return finish(403, { error: 'space' })
      const context = contexts.get(space)
      if (!context || auth !== context.key) return finish(403, { error: 'token' })
      const { db, reviewer, status, refresh } = context
      if (req.method === 'GET') {
        const q = url.searchParams
        const project = q.get('project') || null
        if (path === '/api/report') {
          const report = db.report(q.get('batch'))
          const current = reviewer.status().job
          for (const r of report.runs)
            if (r.phase === 'running' && r.id !== current.batch) r.phase = 'interrupted'
          return finish(200, report)
        }
        if (path === '/api/delivery')
          return finish(200, {
            space,
            activity: db.delivery.activity(),
            cli: fileURLToPath(new URL('./cli.mjs', import.meta.url)),
            dataDir: resolve(options.dir),
            home: options.home || homedir(),
            node: process.execPath,
          })
        if (path === '/api/insights')
          return finish(
            200,
            db.insights({
              project: q.get('scope') ?? '*',
              source: q.get('source') || '',
              days: Number(q.get('days') || 30),
            }),
          )
        if (path === '/api/history') return finish(200, db.history(project, q.get('id')))
        if (path === '/api/curator') return finish(200, reviewer.status())
        if (path === '/api/catalog') return finish(200, { ...db.catalog(), status, demo: !!options.demo })
        if (path === '/api/inventory') {
          const selected = project && db.catalog().projects.find((p) => p.id === project)
          if (project && !selected) return finish(400, { error: '请选择已收录的项目。' })
          if (options.demo) return finish(200, exampleInventory(project))
          const home = options.home || homedir()
          const root = selected?.path?.startsWith('~/') ? resolve(home, selected.path.slice(2)) : null
          if (project && (!root || !root.startsWith(home + '/') || canonical(root) !== root))
            return finish(400, { error: '项目目录不可用，请选择个人全局或本机用户目录下的项目。' })
          if (space) return finish(200, await spaceInventory(syncOptions, space, project, root))
          const context = { home, paths: options.paths, root, legacy: true }
          return finish(200, await extendInventory(inventory(context), options, context))
        }
        if (path === '/api/list')
          return finish(200, {
            sessions: project ? db.sessions(project, q.get('q') || '', q.get('source') || '') : [],
            memories: db.memories(project),
          })
        if (path === '/api/thread') return finish(200, db.thread(project, q.get('session')))
        if (path === '/api/context') return finish(200, db.context(project, q.get('language') || 'zh-CN'))
      }
      if (req.method === 'POST' && req.headers.origin !== origin) return finish(403, { error: 'origin' })
      if (req.method === 'POST' && req.headers['content-type'] === 'application/json') {
        const chunks = []
        let bytes = 0
        for await (const part of req) {
          bytes += part.length
          if (bytes > (path === '/api/review-batch' ? 524288 : path === '/api/edit' ? 114688 : 32768))
            return finish(413, { error: 'size' })
          chunks.push(part)
        }
        if (!!space !== controlled(options.dir)) return finish(409, { error: 'space' })
        const requestBody = JSON.parse(Buffer.concat(chunks).toString())
        if (path.startsWith('/api/curator/')) {
          if (path === '/api/curator/cancel') {
            reviewer.cancel()
            return finish(200, reviewer.status())
          }
          if (path === '/api/curator/settings') return finish(200, reviewer.save(requestBody))
          if (path === '/api/curator/run') {
            if (context.status.busy || reviewer.busy()) return finish(409, { error: 'busy' })
            return finish(202, reviewer.start(requestBody))
          }
          return finish(404, { error: 'unknown' })
        }
        const {
          project,
          id,
          action,
          stamp,
          choice,
          session,
          message,
          body,
          force,
          target,
          origin: bindingOrigin,
        } = requestBody
        if (path === '/api/variant') {
          db.selectVariant(id, project || null, requestBody.token)
          return finish(200, { ok: true })
        }
        if (path === '/api/edit') return finish(201, db.edit(project || null, id, requestBody))
        if (path === '/api/feedback') {
          db.feedback(project || null, id, requestBody.value)
          return finish(200, { ok: true })
        }
        if (path === '/api/review-batch')
          return finish(200, db.reviewBatch(requestBody.batch, requestBody.choices))
        if (path === '/api/copied') {
          db.copied(project || null, id)
          return finish(200, { ok: true })
        }
        if (path === '/api/bind') {
          if (
            target === null &&
            !db.catalog().bindings.some((b) => b.origin === bindingOrigin && b.target === project)
          )
            return finish(409, { error: '绑定已变化，请刷新后重试。' })
          db.bind(target === null ? bindingOrigin : project, target)
          return finish(200, { ok: true })
        }
        if (path === '/api/sync') {
          if (busy()) return finish(409, { error: 'busy' })
          refresh(force === true)
          return finish(202, { ok: true })
        }
        if (path === '/api/review') {
          db.review(project || null, id, action, stamp, choice, requestBody.token)
          return finish(200, { ok: true })
        }
        if (path === '/api/note')
          return finish(201, { id: db.note(project, session, message, body, requestBody.asDecision) })
        if (path === '/api/link') {
          db.link(project, id, session, message)
          return finish(200, { ok: true })
        }
      }
      finish(404, { error: 'not found' })
    } catch {
      finish(400, { error: '请核对项目、来源消息及版本，刷新后重试。' })
    }
  })
  server.on('close', () => {
    for (const { db, reviewer } of contexts.values()) {
      reviewer.close()
      db.close()
    }
  })
  return {
    server,
    key,
    refresh: (force = false, space) => {
      if (!controlled(options.dir) || space) runtime(space).refresh(force)
    },
    status: (space) => contexts.get(space)?.status || { busy: false },
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  const opts = config(process.argv.includes('--demo'))
  const { server, key, refresh } = createApp(opts)
  server.listen(Number(process.env.CHATROOTS_PORT || 7412), '127.0.0.1', () => {
    console.log('ChatRoots · 聊源  ' + (opts.demo ? '示例 / Demo' : '本机 / Local'))
    console.log('请用本机浏览器打开以下私有链接，勿转发。 Private link — do not share.')
    console.log('http://127.0.0.1:' + server.address().port + '/#' + key)
    refresh()
  })
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => server.close())
}
