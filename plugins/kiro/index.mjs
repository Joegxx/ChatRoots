import { join, dirname } from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
import {
  canonical,
  emit,
  files,
  lines,
  localRule,
  projectRules,
  sqlite,
  stat,
  str,
  transcript,
} from '../../packages/ingest/read.mjs'
import { digest } from '../../packages/plugin-sdk/ids.mjs'

export default {
  id: 'kiro',
  label: 'Kiro',
  async collect(ctx) {
    const root = ctx.paths.kiro
    const sessions = new Map()
    for (const path of files(join(root, 'sessions'), /^session\.json$/, 2)) {
      try {
        const meta = JSON.parse(readFileSync(path, 'utf8'))
        const id = meta.id
        if (!id) continue
        const roots = [
          ...new Set((meta.workspacePaths || meta.rootPaths || []).map(canonical).filter(Boolean)),
        ]
        const project = ctx.project(roots.length === 1 ? roots[0] : null, 'kiro-' + id)
        sessions.set(id, project)
        const pathlog = join(dirname(path), 'messages.jsonl')
        if (!stat(pathlog)?.isFile()) continue
        const stamp = ctx.stamp(path, pathlog)
        if (ctx.reuse(stamp, id, project)) continue
        const t = transcript()
        for await (const o of lines(
          pathlog,
          ctx,
          (l) =>
            !/"payload"\s*:\s*\{\s*"type"\s*:\s*"(?:tool_call|tool_result|session_metadata|ContextualHookInvoked|turn_start|turn_end)"/.test(
              l.slice(0, 220),
            ),
        )) {
          const p = o.payload
          if (!['user', 'assistant'].includes(p?.type)) continue
          t.push(p.type, p.content, o.id || p.responseMessageId, o.timestamp)
        }
        emit(ctx, id, project, meta.title, t.rows, meta.lastModifiedAt, stamp)
      } catch {
        ctx.issue('conversation-read')
      }
    }
    // The default store owns the legacy key. Keep accounts anonymous and never
    // collapse divergent records into one revision based on an ID alone.
    const identities = join(root, 'identities')
    const stores = [root]
    if (stat(identities)?.isDirectory()) {
      for (const e of readdirSync(identities, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (
          e.isDirectory() &&
          !e.name.startsWith('.') &&
          stat(join(identities, e.name, 'memories'))?.isDirectory()
        )
          stores.push(join(identities, e.name))
      }
    }
    const groups = new Map()
    for (const location of stores)
      sqlite(join(location, 'memories', 'memories.db'), (db, has) => {
        if (!has('memories')) throw Error('Unknown Kiro memory schema')
        for (const r of db
          .prepare('SELECT id,scopes,title,summary,content,why,how_to_apply,session_id FROM memories')
          .iterate()) {
          let scopes = []
          try {
            scopes = JSON.parse(r.scopes)
          } catch {
            ctx.issue('scope-unreadable')
          }
          const global = Array.isArray(scopes) && scopes.length === 1 && scopes[0] === 'Global'
          const linked = sessions.has(r.session_id)
          const project = global
            ? null
            : linked
              ? sessions.get(r.session_id)
              : ctx.project(null, 'kiro-memory-' + digest(str(r.scopes) || r.id))
          const body = [str(r.content) || str(r.summary), str(r.why), str(r.how_to_apply)]
            .filter(Boolean)
            .join('\n\n')
          if (!body.trim()) continue
          const group = groups.get(r.id) || new Map()
          groups.set(r.id, group)
          const signature = digest(JSON.stringify([project, scopes, r.title, body, r.session_id]))
          if (group.has(signature)) continue
          group.set(signature, {
            key: location === root ? 'native:' + r.id : 'identity:' + digest(location + ':' + r.id),
            kind: 'native',
            title: r.title,
            project,
            body,
            evidence: r.session_id ? [{ sourceId: 'kiro', session: r.session_id }] : [],
          })
        }
      })
    for (const [native, variants] of groups) {
      const fingerprint =
        variants.size > 1 ? digest(JSON.stringify([native, ...[...variants.keys()].sort()])) : undefined
      for (const entry of variants.values()) ctx.memory({ ...entry, conflict: fingerprint })
    }
    for (const file of files(join(root, 'steering'), /\.md$/i, 1)) localRule(ctx, file, null, 'steering')
    projectRules(ctx, [], '.kiro/steering', 'steering')
  },
}
