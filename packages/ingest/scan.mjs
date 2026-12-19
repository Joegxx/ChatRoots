import { homedir } from 'node:os'
import { join, basename } from 'node:path'
import { digest, sid, mid } from '../plugin-sdk/ids.mjs'
import { canonical, redact, stat } from './read.mjs'
import codex from '../../plugins/codex/index.mjs'
import claude from '../../plugins/claude/index.mjs'
import opencode from '../../plugins/opencode/index.mjs'
import kiro from '../../plugins/kiro/index.mjs'

import workbuddy from '../../plugins/workbuddy/index.mjs'
export const sources = [codex, claude, opencode, kiro]
export const adapters = [...sources, workbuddy]
export function locations(home = homedir(), env = process.env) {
  const conf = env.XDG_CONFIG_HOME || join(home, '.config')
  return {
    codex: env.CODEX_HOME || join(home, '.codex'),
    claude: env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
    opencode: env.OPENCODE_DATA_DIR || join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'opencode'),
    openconfig: env.OPENCODE_CONFIG_DIR || join(conf, 'opencode'),
    workbuddy: env.WORKBUDDY_HOME || join(home, '.workbuddy'),
    kiro: env.KIRO_HOME || join(home, '.kiro'),
  }
}

export async function collect(plugin, home, paths, previous = new Map(), instance = plugin) {
  const groups = new Map()
  const roots = new Map(),
    issues = {},
    sessions = new Map(),
    memories = new Map()
  const issue = (code) => {
    issues[code] = (issues[code] || 0) + 1
  }
  const id = instance.id
  const deleted = [],
    references = new Map()
  if (paths[plugin.id] && !stat(paths[plugin.id])?.isDirectory()) issue('source-missing')
  const ctx = {
    home: canonical(home) || home,
    paths,
    roots,
    issue,
    deleted(nativeId) {
      deleted.push(sid(id, nativeId))
    },
    reference(project) {
      references.set(project, (references.get(project) || 0) + 1)
    },
    inbox() {
      const key = 'g-' + digest(id).slice(0, 24)
      groups.set(key, { id: key, label: instance.label + ' · 独立会话', path: '' })
      return key
    },
    project(cwd, fallback) {
      const path = canonical(cwd)
      const key = (path ? 'p-' : 'u-') + digest(path || id + '|' + fallback).slice(0, 24)
      roots.set(key, path)
      return key
    },
    stamp(...paths) {
      return digest(
        JSON.stringify(
          paths.map((p) => {
            const info = stat(p)
            return [p, info?.ino, info?.size, info?.mtimeMs, info?.ctimeMs]
          }),
        ),
      )
    },
    reuse(stamp, nativeId, project) {
      const prior = previous.get(stamp)
      if (!prior || prior.id !== sid(id, nativeId) || prior.project !== project) return false
      sessions.set(prior.id, { cached: true, project, key: prior.id, fingerprint: prior.fingerprint })
      return true
    },
    session(row) {
      const key = sid(id, row.id)
      const messages = row.messages.map((m) => ({
        id: mid(id, row.id, m.id),
        role: m.role,
        text: m.text,
        time: m.time || 0,
      }))
      const fingerprint = digest(JSON.stringify([row.project, row.title, messages]))
      if (sessions.has(key)) {
        issue('duplicate-id')
        return
      }
      sessions.set(key, {
        key,
        project: row.project,
        title: row.title,
        time: row.time,
        messages,
        fingerprint,
        stamp: row.stamp,
      })
    },
    memory(row) {
      const body = redact(row.body)
      const evidence = (row.evidence || []).map((e) => ({
        source: e.sourceId === plugin.id ? id : e.sourceId,
        sid: sid(e.sourceId === plugin.id ? id : e.sourceId, e.session),
        mid: e.message ? mid(e.sourceId === plugin.id ? id : e.sourceId, e.session, e.message) : null,
        digest: e.digest || null,
        role: e.role || null,
      }))
      const title = redact(row.title || body.split('\n')[0]).slice(0, 130)
      const hash = digest(JSON.stringify([body, evidence, title, row.kind]))
      const key = digest(JSON.stringify([id, row.project, row.key]))
      if (memories.has(key)) throw Error('Duplicate memory key')
      memories.set(key, {
        key,
        native: row.key,
        kind: row.kind,
        project: row.project,
        title,
        body,
        evidence,
        hash,
        version: row.revision,
        conflict: row.conflict,
      })
    },
  }
  await plugin.collect(ctx)
  const projects = [...roots].map(([id, p]) => ({
    id,
    label: p ? basename(p) || p : '待分配 · ' + instance.label + ' ' + id.slice(2, 8),
    path: p ? (p === home ? '~' : p.startsWith(home + '/') ? '~' + p.slice(home.length) : p) : '',
  }))
  return {
    id,
    label: instance.label,
    sessions: [...sessions.values()],
    memories: [...memories.values()],
    projects: [...projects, ...groups.values()],
    issues,
    deleted,
    references,
    roots,
    home: ctx.home,
  }
}
