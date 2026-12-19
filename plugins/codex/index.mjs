import { join, basename } from 'node:path'
import {
  emit,
  files,
  latest,
  lines,
  localRule,
  projectRules,
  sqlite,
  str,
  transcript,
} from '../../packages/ingest/read.mjs'
import { digest } from '../../packages/plugin-sdk/ids.mjs'

const excludeBody =
  /^\s*(?:# AGENTS\.md instructions for |<(?:environment_context|permissions instructions|user_instructions|turn_aborted|INSTRUCTIONS)>)/i
async function rollout(file, ctx, catalog) {
  let header = {}
  const items = transcript(),
    events = transcript()
  for await (const row of lines(
    file,
    ctx,
    (line) =>
      !/^.{0,170}"type"\s*:\s*"(?:function_call_output|custom_tool_call_output|reasoning)"/.test(line),
  )) {
    const p = row.payload ?? {}
    if (row.type === 'session_meta') header = p
    if (row.type === 'event_msg') {
      if (p.type === 'user_message') events.push('user', p.message, p.id, row.timestamp)
      if (p.type === 'agent_message') events.push('assistant', p.message, p.id, row.timestamp)
    }
    if (row.type === 'response_item' && p.type === 'message') {
      const first = Array.isArray(p.content) ? p.content[0]?.text : p.content
      if (p.role === 'user' && excludeBody.test(first)) continue
      items.push(p.role, p.content, p.id, row.timestamp)
    }
  }
  let rows = items.rows
  if (!rows.some((r) => r.role === 'user') && events.rows.some((r) => r.role === 'user')) rows = events.rows
  if (!rows.length) rows = events.rows
  const id = header.id || basename(file).replace(/\.jsonl(\.zst)?$/, '')
  const meta = catalog.get(id)
  return { id, rows, meta, cwd: header.cwd || meta?.cwd }
}

export default {
  id: 'codex',
  label: 'Codex',
  async collect(ctx) {
    const root = ctx.paths.codex
    const catalog = new Map(),
      seen = new Set(),
      sessions = new Map()
    sqlite(latest(root, /^state_\d+\.sqlite$/), (db, has) => {
      if (has('threads'))
        for (const r of db.prepare('SELECT id,cwd,title FROM threads').iterate()) catalog.set(r.id, r)
    })
    const publish = (id, cwd, rows, title) => {
      if (!rows.length) return
      const project = ctx.project(cwd, 'codex-' + id)
      sessions.set(id, project)
      emit(ctx, id, project, str(title), rows)
      seen.add(id)
    }
    const paths = ['sessions', 'archived_sessions'].flatMap((dir) =>
      files(join(root, dir), /\.jsonl(\.zst)?$/, 3),
    )
    for (const path of paths) {
      try {
        const { id, rows, meta, cwd } = await rollout(path, ctx, catalog)
        if (!seen.has(id)) publish(id, cwd, rows, meta?.title)
      } catch {
        ctx.issue('rollout-read')
      }
    }
    // Fallback only for threads without a usable rollout. No tool or reasoning payloads.
    sqlite(latest(root, /^thread_history_\d+\.sqlite$/), (db, has) => {
      if (!has('thread_items')) return
      const grouped = new Map()
      for (const r of db
        .prepare(
          "SELECT thread_id,item_id,item_type,item_json,created_at_ms FROM thread_items WHERE item_type IN ('userMessage','agentMessage') ORDER BY thread_id,rollout_ordinal",
        )
        .iterate()) {
        if (seen.has(r.thread_id)) continue
        const rows = grouped.get(r.thread_id) ?? transcript()
        try {
          const p = JSON.parse(r.item_json)
          if (r.item_type === 'userMessage') rows.push('user', p.content, r.item_id, r.created_at_ms)
          else rows.push('assistant', p.text, r.item_id, r.created_at_ms)
          grouped.set(r.thread_id, rows)
        } catch {
          ctx.issue('history-record')
        }
      }
      for (const [id, rows] of grouped) publish(id, catalog.get(id)?.cwd, rows.rows, catalog.get(id)?.title)
    })
    sqlite(latest(root, /^memories_\d+\.sqlite$/), (db, has) => {
      if (!has('stage1_outputs')) return
      for (const row of db
        .prepare('SELECT thread_id,raw_memory,rollout_summary FROM stage1_outputs')
        .iterate()) {
        const body = str(row.raw_memory) || str(row.rollout_summary)
        const session = row.thread_id
        if (!body.trim() || !session) continue
        ctx.memory({
          key: 'thread:' + session,
          kind: 'native',
          title: 'Codex · 会话记忆',
          body,
          project: sessions.get(session) ?? ctx.project(catalog.get(session)?.cwd, 'codex-' + session),
          evidence: [{ sourceId: 'codex', session }],
        })
      }
    })
    for (const file of files(join(root, 'memories'), /\.md$/i, 2)) {
      const name = basename(file)
      const session = [...sessions.keys()].find((id) => name.includes(id))
      if (session) localRule(ctx, file, sessions.get(session), 'native', [{ sourceId: 'codex', session }])
      else {
        // Consolidated memories may mix projects. Keep them away from automatic global recall.
        localRule(ctx, file, ctx.project(null, 'codex-memory-' + digest(root)), 'native')
      }
    }
    localRule(ctx, join(root, 'AGENTS.md'))
    localRule(ctx, join(root, 'AGENTS.override.md'))
    projectRules(ctx, ['AGENTS.md', 'AGENTS.override.md'])
  },
}
