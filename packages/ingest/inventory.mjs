import { statSync, realpathSync, openSync, readSync, closeSync, readdirSync } from 'node:fs'
import { join, relative, basename, isAbsolute, sep } from 'node:path'
import { homedir } from 'node:os'
import { locations } from './scan.mjs'
import { redact } from './read.mjs'
import { discoverCodex } from '../../plugins/codex/inventory.mjs'
import { discoverClaude } from '../../plugins/claude/inventory.mjs'
import { discoverOpencode } from '../../plugins/opencode/inventory.mjs'
import { discoverKiro } from '../../plugins/kiro/inventory.mjs'

import { discoverWorkBuddy } from '../../plugins/workbuddy/inventory.mjs'
const adapters = {
  workbuddy: discoverWorkBuddy,
  codex: discoverCodex,
  claude: discoverClaude,
  opencode: discoverOpencode,
  kiro: discoverKiro,
}
const inside = (base, path) => {
  const rel = relative(base, path)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}
const clean = (str, n = 120) =>
  redact(str)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, n)
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})

// Only the local service chooses roots. A project must never make us follow links outside its tree.
export function inventory({
  home = homedir(),
  paths = locations(home),
  root = null,
  only,
  legacy = false,
  isolated = false,
  includeGlobal = true,
} = {}) {
  const items = [],
    issues = [],
    cache = new Map(),
    dirs = new Map()
  if (root === home) root = null
  const bases = [home, ...Object.values(paths)].filter(Boolean)
  const short = (path) =>
    root && inside(root, path)
      ? './' + relative(root, path)
      : inside(home, path)
        ? '~/' + relative(home, path)
        : '…/' + basename(path)
  let agent
  function issue(path, reason = 'read') {
    issues.push({ agent, source: clean(short(path), 260), reason })
  }
  function allowed(path) {
    const real = realpathSync(path)
    if (isolated) {
      if (real !== path) return false
      if (root && inside(root, path)) {
        if (inside(join(root, '.agents'), path) || (inside(join(root, '.claude'), path) && only !== 'claude'))
          return false
        return true
      }
      if (!includeGlobal) return false
      return (
        [paths[only], only === 'opencode' && paths.openconfig].some((base) => base && inside(base, path)) ||
        (only === 'claude' && path === join(home, '.claude.json'))
      )
    }
    if (root && inside(root, path)) return inside(root, real)
    return bases.some((b) => inside(b, real))
  }
  function read(path, head = false) {
    if (cache.has(path)) return cache.get(path)
    let result = ''
    try {
      if (!allowed(path)) {
        if (isolated) return ''
        throw Error()
      }
      const s = statSync(path)
      if (!s.isFile() || (!head && s.size > 8 * 1024 * 1024)) throw Error()
      const fd = openSync(path, 'r')
      try {
        const buf = Buffer.alloc(Math.min(s.size, head ? 8192 : s.size))
        result = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0))
      } finally {
        closeSync(fd)
      }
    } catch (e) {
      if (!['ENOENT', 'ENOTDIR'].includes(e.code)) issue(path)
    }
    cache.set(path, result)
    return result
  }
  function json(path) {
    const raw = read(path)
    if (!raw) return {}
    try {
      // Preserve quoted URLs when stripping JSONC comments and trailing commas.
      const text = raw
        .replace(/^\uFEFF/, '')
        .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (s) => (s[0] === '"' ? s : ' '))
        .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (s) => (s[0] === '"' ? s : ''))
      const data = JSON.parse(text)
      if (!data || Array.isArray(data) || typeof data !== 'object') throw Error()
      return data
    } catch {
      issue(path, 'format')
      return {}
    }
  }
  function folders(dir) {
    if (dirs.has(dir)) return dirs.get(dir)
    let result = []
    try {
      if (!allowed(dir)) {
        if (isolated) return []
        throw Error()
      }
      result = readdirSync(dir, { withFileTypes: true })
        .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort()
      if (result.length > 2000) {
        result = result.slice(0, 2000)
        issue(dir, 'limit')
      }
    } catch (e) {
      if (!['ENOENT', 'ENOTDIR'].includes(e.code)) issue(dir)
    }
    dirs.set(dir, result)
    return result
  }
  for (const [id, scan] of Object.entries(adapters)) {
    if ((only && id !== only) || (legacy && id === 'workbuddy')) continue
    agent = id
    const map = new Map()
    function add(type, name, path, meta = {}) {
      name = clean(name)
      if (!name) return
      const key = type + '|' + name
      const prev = map.get(key)
      const source = clean(short(path), 260)
      const scope = meta.scope || (root && inside(root, path) ? 'project' : 'global')
      if (prev?.scope === 'project' && scope === 'global') return
      const row = { agent, type, name, source, scope, status: 'configured', ...meta }
      if (prev) row.origins = [...new Set([...(prev.origins || [prev.source]), source])]
      map.set(key, row)
    }
    function servers(set, path, flags = {}) {
      for (const [k, server] of Object.entries(object(set))) {
        const v = object(server)
        const prev = map.get('mcp|' + clean(k))
        const protocol =
          v.type === 'sse'
            ? 'SSE'
            : v.url || v.type === 'remote' || v.type === 'http'
              ? 'HTTP'
              : v.command || v.type === 'local' || v.type === 'stdio'
                ? 'stdio'
                : prev?.protocol || '—'
        const status =
          flags.disabled || v.disabled === true || v.enabled === false || server === false
            ? 'disabled'
            : flags.check || protocol === '—'
              ? 'check'
              : 'configured'
        add('mcp', k, path, { protocol, status, ...(flags.project ? { scope: 'project' } : {}) })
      }
    }
    function skills(
      dir,
      { status = 'installed', prefix = '', project = false, disabled = () => false } = {},
    ) {
      for (const folder of folders(dir)) {
        const file = join(dir, folder, 'SKILL.md')
        const raw = read(file, true)
        if (!raw.trim()) continue
        const head = raw.replace(/^\uFEFF/, '').match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\s|$)/)?.[1] || ''
        const value = (k) =>
          (head.match(new RegExp('^' + k + ':[ \\t]*(.*)$', 'm'))?.[1] || '')
            .trim()
            .replace(/^['"]|['"]$/g, '')
        const name = value('name') || folder
        const brief = value('description')
        const description = /^[|>][+-]?$/.test(brief) ? '' : clean(brief, 260)
        add('skill', prefix + name, file, {
          description,
          ...(project ? { scope: 'project' } : {}),
          status: disabled(name, file) ? 'disabled' : status,
        })
      }
    }
    function disable(type, names) {
      if (Array.isArray(names))
        for (const n of names) {
          const item = map.get(type + '|' + clean(n))
          if (item) item.status = 'disabled'
        }
    }
    try {
      scan({ home, paths, root, read, json, folders, servers, skills, disable, issue })
    } catch {
      issues.push({ agent, source: id, reason: 'format' })
    }
    items.push(...map.values())
  }
  return { items: items.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })), issues }
}
