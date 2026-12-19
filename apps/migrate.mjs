import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { readFileSync, existsSync, writeFileSync, unlinkSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { config } from './start.mjs'
import { backupLegacy, ensure } from '../packages/migration/snapshot.mjs'
import { reviewSession } from '../packages/migration/review.mjs'
import { applyConfirmed } from '../packages/migration/apply.mjs'

export function reviewServer(options) {
  const review = reviewSession(options)
  const key = randomBytes(32).toString('base64url')
  const files = new Map([
    ['/', ['text/html', 'index.html']],
    ['/wizard.js', ['text/javascript', 'wizard.js']],
    ['/wizard.css', ['text/css', 'wizard.css']],
    ['/brand.svg', ['image/svg+xml', '../web/brand.svg']],
  ])
  const server = createServer(async (req, res) => {
    function reply(code, data, mime = 'application/json') {
      res.writeHead(code, {
        'Content-Type': mime + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy':
          "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
      })
      res.end(mime === 'application/json' ? JSON.stringify(data) : data)
    }
    try {
      const host = '127.0.0.1:' + server.address().port,
        origin = 'http://' + host
      if (
        req.headers.host !== host ||
        req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && req.headers.origin !== origin)
      )
        return reply(403, { error: 'origin' })
      const path = new URL(req.url, origin).pathname
      if (req.method === 'GET' && files.has(path)) {
        const [type, file] = files.get(path)
        return reply(
          200,
          path === '/brand.svg' && options.brandIcon
            ? options.brandIcon
            : readFileSync(new URL('./migration/' + file, import.meta.url)),
          type,
        )
      }
      if (req.headers['x-chatroots'] !== key) return reply(403, { error: 'token' })
      if (req.method === 'GET' && path === '/api/plan') return reply(200, review.read())
      if (req.method === 'GET' && path.startsWith('/api/preview/'))
        return reply(200, review.preview(path.slice('/api/preview/'.length)))
      if (req.method === 'POST' && path === '/api/decisions') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
          return reply(403, { error: 'origin' })
        const parts = []
        let size = 0
        for await (const part of req) {
          size += part.length
          if (size > 4194304) return reply(413, { error: 'size' })
          parts.push(part)
        }
        return reply(200, review.update(JSON.parse(Buffer.concat(parts).toString())))
      }
      return reply(404, { error: 'unknown' })
    } catch (e) {
      const code = ['stale', 'incomplete', 'overlap', 'save-first'].includes(e.message)
        ? e.message
        : 'invalid'
      return reply(code === 'stale' ? 409 : 400, { error: code })
    }
  })
  return { server, key }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  const { values: v } = parseArgs({
    options: {
      ...Object.fromEntries(
        ['source', 'snapshot', 'review', 'compare', 'compare-source', 'port', 'to', 'icon'].map((k) => [
          k,
          { type: 'string' },
        ]),
      ),
      open: { type: 'boolean' },
      apply: { type: 'boolean' },
      backup: { type: 'boolean' },
    },
  })
  const source = resolve(v.source || config().dir)
  ensure(v.snapshot, 'Specify --snapshot')
  const snapshot = resolve(v.snapshot)
  const review = resolve(v.review || snapshot + '-review')
  const policy = join(review, 'policy.json')
  ensure(!v['compare-source'] || v.compare, 'Specify --compare')
  const opts = {
    source,
    snapshot,
    review,
    brandIcon: v.icon ? readFileSync(resolve(v.icon), 'utf8') : undefined,
    compareSource: v['compare-source'] ? resolve(v['compare-source']) : undefined,
    compare: v.compare ? resolve(v.compare) : undefined,
    policy: existsSync(policy)
      ? JSON.parse(readFileSync(policy, 'utf8'))
      : {
          work: { roots: ['~/work', '~/code/work'] },
          personal: { roots: ['~/personal', '~/code/personal'] },
        },
  }
  if (v.apply) {
    ensure(v.to && !v.backup && !v.open, 'Specify a new --to directory')
    console.log(applyConfirmed(opts, resolve(v.to)))
  } else {
    ensure(!v.to)
    if (v.backup) backupLegacy(source, snapshot)
    const { server, key } = reviewServer(opts)
    server.listen(Number(v.port || 7414), '127.0.0.1', () => {
      const url = 'http://127.0.0.1:' + server.address().port + '/#' + key
      console.log('ChatRoots B.1 · Local review only')
      if (v.open && process.platform === 'darwin') {
        const file = join(review, 'private-link')
        writeFileSync(file, url, { mode: 0o600 })
        server.once('close', () => {
          if (existsSync(file) && readFileSync(file, 'utf8') === url) unlinkSync(file)
        })
        execFile('/usr/bin/open', [url], (e) => {
          if (e) console.error('Open the private link from the review directory')
        })
      } else console.log(url)
    })
    for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => server.close())
  }
}
