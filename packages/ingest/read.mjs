import { DatabaseSync } from 'node:sqlite'
import { createReadStream, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { createZstdDecompress } from 'node:zlib'
import { createInterface } from 'node:readline'
import { join, isAbsolute, dirname, relative } from 'node:path'
import { digest } from '../plugin-sdk/ids.mjs'

export const str = (v) => (typeof v === 'string' ? v : '')
export const time = (v) => (Number.isFinite(+v) && +v > 0 ? (+v < 1e11 ? +v * 1000 : +v) : Date.parse(v) || 0)
export function stat(path) {
  try {
    const st = lstatSync(path)
    return st.isSymbolicLink() ? null : st
  } catch (e) {
    if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e
    return null
  }
}
export function files(root, re, depth = 0) {
  if (!stat(root)?.isDirectory()) return []
  const result = []
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.isSymbolicLink()) continue
    const path = join(root, e.name)
    if (e.isDirectory() && depth > 0) result.push(...files(path, re, depth - 1))
    if (e.isFile() && re.test(e.name)) result.push(path)
  }
  return result.sort()
}
export const latest = (base, re) =>
  files(base, re)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1)
export function sqlite(file, read) {
  if (!file || !stat(file)?.isFile()) return
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500; PRAGMA trusted_schema=OFF; BEGIN')
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(t)
    return read(db, has)
  } finally {
    db.close()
  }
}
export async function* lines(file, ctx, accept = () => true) {
  const input = createReadStream(file)
  const stream = file.endsWith('.zst') ? input.pipe(createZstdDecompress()) : input
  if (stream !== input) input.on('error', (e) => stream.destroy(e))
  const reader = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (!line || !accept(line)) continue
      let o
      try {
        o = JSON.parse(line)
      } catch {
        ctx.issue('invalid-jsonl')
        continue
      }
      if (o && typeof o === 'object') yield o
    }
  } finally {
    reader.close()
    stream.destroy()
    input.destroy()
  }
}
// Only user and assistant text. Never export tool results, reasoning or embedded context objects.
export function plain(v) {
  if (typeof v === 'string') return v
  if (!Array.isArray(v)) return ''
  return v
    .filter((b) => b && ['input_text', 'output_text', 'text'].includes(b.type))
    .map((b) => str(b.text))
    .join('\n')
}
export function redact(s) {
  return str(s)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private key]')
    .replace(/\b(?:sk-[\w-]{16,}|gh[opsu]_[\w]{16,}|github_pat_[\w]{16,}|AKIA[A-Z0-9]{16})/g, '[redacted]')
    .replace(/(\b(?:Bearer|Basic)\s+)[a-z\d._~+\/-]{8,}=*/gi, '$1[redacted]')
    .replace(
      /(\b(?:password|api[_-]?key|secret|access[_-]?token|authorization)["']?\s*[:=]\s*["']?)[^"'\s,;]{6,}/gi,
      '$1[redacted]',
    )
    .replace(/(https?:\/\/)[^/\s@]+:[^/\s@]+@/g, '$1[redacted]@')
}
export function transcript() {
  const rows = [],
    seen = new Set(),
    counts = new Map()
  return {
    rows,
    push(role, body, id, when) {
      const text = redact(plain(body)).trim()
      if (!text || !['user', 'assistant'].includes(role)) return
      const stamp = time(when)
      const hash = digest(JSON.stringify([role, stamp, text]))
      const n = (counts.get(hash) || 0) + 1
      counts.set(hash, n)
      const key = str(id) || 'auto-' + hash + '-' + n
      if (seen.has(key)) return
      seen.add(key)
      rows.push({ id: key, role, text, time: stamp })
    },
  }
}
export function emit(ctx, id, project, title, rows, updated, stamp) {
  if (!id || !rows.length) return
  const t = redact(title || rows.find((m) => m.role === 'user')?.text || rows[0].text)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
  ctx.session({
    id,
    project,
    stamp,
    title: t || '无标题',
    messages: rows,
    time: Math.max(time(updated), rows.at(-1).time || 0),
  })
}
export function canonical(cwd) {
  if (!str(cwd) || !isAbsolute(cwd) || cwd.includes('\0')) return null
  try {
    return realpathSync(cwd)
  } catch {
    return null
  }
}
export function localRule(ctx, file, project = null, kind = 'instruction', evidence = []) {
  const st = stat(file)
  if (!st?.isFile()) return
  if (st.size > 2 * 1024 * 1024) {
    ctx.issue('large-document')
    return
  }
  const raw = readFileSync(file, 'utf8').trim()
  if (!raw) return
  const name = file.split(/[\\/]/).pop()
  const title = raw.startsWith('---') ? raw.match(/^name:\s*(.+)$/m)?.[1] : null
  ctx.memory({
    key: 'file:' + digest(file),
    title: redact(title || name).slice(0, 120),
    project,
    kind,
    body: redact(raw),
    evidence,
  })
}
// Only read literal, recognized rule files in a source-confirmed local workspace.
// Never dereference symlinked .claude/.kiro directories or nested rule file links.
export function projectRules(ctx, relativeFiles, subfolder, kind = 'instruction') {
  for (const [id, path] of ctx.roots) {
    if (!path || path === ctx.home || relative(ctx.home, path).startsWith('..') || dirname(path) === path)
      continue
    for (const rel of relativeFiles) {
      const p = join(path, rel)
      if (canonical(dirname(p)) === dirname(p)) localRule(ctx, p, id, kind)
    }
    if (subfolder) {
      const dir = join(path, subfolder)
      if (canonical(dir) === dir) for (const p of files(dir, /\.md$/i)) localRule(ctx, p, id, kind)
    }
  }
}
