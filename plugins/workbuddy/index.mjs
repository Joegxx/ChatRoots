import { join, basename, relative } from 'node:path'
import {
  canonical,
  emit,
  files,
  lines,
  localRule,
  sqlite,
  stat,
  str,
  transcript,
} from '../../packages/ingest/read.mjs'

// Never persist a vendor account ID. An account switch invalidates the approved profile.
export function workBuddyProfile(root) {
  return sqlite(join(root, 'workbuddy.db'), (db, has) => {
    if (!has('sessions')) throw Error('Unknown WorkBuddy schema')
    if (
      !db
        .prepare('PRAGMA table_info(sessions)')
        .all()
        .some((c) => c.name === 'user_id')
    )
      return null
    const rows = db
      .prepare(
        "SELECT DISTINCT user_id FROM sessions WHERE deleted_at IS NULL AND user_id IS NOT NULL AND user_id<>'' LIMIT 2",
      )
      .all()
    if (rows.length > 1) throw Error('Multiple WorkBuddy accounts')
    return (
      rows[0]?.user_id ??
      db
        .prepare(
          "SELECT user_id FROM sessions WHERE user_id IS NOT NULL AND user_id<>'' ORDER BY deleted_at DESC LIMIT 1",
        )
        .get()?.user_id ??
      null
    )
  })
}

// The SQLite index is authoritative. A leftover transcript must never resurrect a deleted chat.
export default {
  id: 'workbuddy',
  label: 'WorkBuddy',
  async collect(ctx) {
    const root = ctx.paths.workbuddy
    const index = join(root, 'workbuddy.db')
    const before = ctx.stamp(index, index + '-wal')
    const list = sqlite(index, (db, has) => {
      if (!has('sessions')) throw Error('Unknown WorkBuddy index')
      const columns = new Set(
        db
          .prepare('PRAGMA table_info(sessions)')
          .all()
          .map((c) => c.name),
      )
      const optional = ['custom_title', 'title', 'updated_at'].filter((k) => columns.has(k))
      return db
        .prepare('SELECT id,cwd,deleted_at' + optional.map((k) => ',' + k).join('') + ' FROM sessions')
        .all()
    })
    if (!list) return ctx.issue('missing-index')
    const logs = new Map()
    for (const file of files(join(root, 'projects'), /\.jsonl$/, 1)) {
      const id = basename(file, '.jsonl')
      if (logs.has(id)) ctx.issue('duplicate-log')
      logs.set(id, file)
    }
    for (const item of list) {
      const id = str(item.id)
      if (!id) return ctx.issue('invalid-session')
      if (item.deleted_at != null) {
        ctx.deleted(id)
        continue
      }
      const file = logs.get(id)
      if (!file) {
        ctx.issue('missing-log')
        continue
      }
      const project = ctx.project(item.cwd, 'workbuddy-' + id)
      const stamp = ctx.stamp(index, index + '-wal', file)
      if (ctx.reuse(stamp, id, project)) continue
      const t = transcript()
      for await (const event of lines(file, ctx)) {
        if (event.type !== 'message' || !['user', 'assistant'].includes(event.role)) continue
        if (event.sessionId !== id) {
          ctx.issue('session-mismatch')
          continue
        }
        if (!event.isMeta && !event.isCompactSummary)
          t.push(event.role, event.content, event.id, event.timestamp)
      }
      if (stamp !== ctx.stamp(index, index + '-wal', file)) ctx.issue('log-changed')
      if (!t.rows.length) ctx.issue('empty-transcript')
      emit(ctx, id, project, str(item.custom_title) || str(item.title), t.rows, item.updated_at, stamp)
    }
    if (before !== ctx.stamp(index, index + '-wal')) ctx.issue('index-changed')
    for (const [project, cwd] of ctx.roots) {
      if (!cwd || cwd === ctx.home || relative(ctx.home, cwd).startsWith('..')) continue
      const dir = join(cwd, '.workbuddy', 'memory')
      if (canonical(dir) !== dir) continue
      localRule(ctx, join(dir, 'MEMORY.md'), project, 'native')
      // Daily notes are context, never durable memory candidates.
      for (const path of files(dir, /^\d{4}-\d{2}-\d{2}([_-].*)?\.md$/)) ctx.reference(project)
    }
    if (stat(root)?.isDirectory()) {
      localRule(ctx, join(root, 'MEMORY.md'), null, 'native')
      const dir = join(root, 'memory')
      if (canonical(dir) === dir) localRule(ctx, join(dir, 'MEMORY.md'), null, 'native')
    }
  },
}
