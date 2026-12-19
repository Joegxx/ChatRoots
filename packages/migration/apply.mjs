import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { join, dirname, sep } from 'node:path'
import { store } from '../store/service.mjs'
import { initialize, control, spaceDir } from '../spaces/control.mjs'
import { digest } from '../plugin-sdk/ids.mjs'
import { checkedSnapshot, ensure, memoryTables, revisionTables } from './snapshot.mjs'
import { validateChoices, destinations } from './plan.mjs'
import { loadReview, checkSources } from './review.mjs'

const ids = (rows) => new Set(rows.map((r) => r.id))
const by = (rows, key, keep) => rows.filter((r) => keep.has(r[key]))
function subset({ data, byKey }, choices, space) {
  const belongs = (kind, raw) => choices[byKey.get(kind + ':' + raw)] === space
  const out = {
    chat: data.chat.filter((c) => belongs('chat', c.id)),
    memory: data.memory.filter((m) => belongs('memory', m.id)),
  }
  const memories = ids(out.memory)
  out.revision = by(data.revision, 'memory_id', memories)
  const revisions = ids(out.revision)
  for (const name of revisionTables) out[name] = by(data[name], 'revision_id', revisions)
  for (const name of memoryTables) out[name] = by(data[name], 'memory_id', memories)
  const batches = new Set(out.batch_entry.map((r) => r.batch_id))
  for (const row of out.assessment_history) {
    batches.add(row.batch_id)
    batches.add(row.next_batch)
  }
  out.review_batch = by(data.review_batch, 'id', batches).map((b) => {
    const count = out.batch_entry.filter((e) => e.batch_id === b.id).length
    return {
      ...b,
      total: count === data.batch_entry.filter((e) => e.batch_id === b.id).length ? b.total : count,
      phase: b.phase === 'running' ? 'interrupted' : b.phase,
    }
  })
  out.delivery_item = by(data.delivery_item, 'revision_id', revisions)
  const events = new Set(out.delivery_item.map((i) => i.event_id))
  const projects = new Set([...out.chat, ...out.memory].map((m) => m.project))
  for (const p of data.project) if (belongs('project', p.id)) projects.add(p.id)
  for (const name of revisionTables) for (const r of out[name]) if (r.scope) projects.add(r.scope)
  // Empty delivery and review attempts have no record to establish ownership.
  // They remain in the original snapshot only.
  out.delivery_event = data.delivery_event
    .filter((e) => events.has(e.id))
    .map((e) => ({ ...e, matches: out.delivery_item.filter((i) => i.event_id === e.id).length }))
  for (const e of out.delivery_event) if (e.project) projects.add(e.project)
  out.binding = by(data.binding, 'origin', projects)
  for (const b of out.binding) projects.add(b.target)
  out.project = by(data.project, 'id', projects)
  out.pinned_project = out.project
    .filter((p) => belongs('project', p.id) || data.pinned_project.some((x) => x.project === p.id))
    .map((p) => ({ project: p.id }))
  const sources = new Set([...out.memory, ...out.chat, ...out.evidence].map((r) => r.source))
  out.source = by(data.source, 'id', sources)
  return out
}
function copyRows(db, table, rows) {
  if (!rows.length) return
  const fields = db
    .prepare('SELECT * FROM ' + table + ' LIMIT 0')
    .columns()
    .map((c) => c.name)
  const put = db.prepare('INSERT INTO ' + table + ' VALUES(' + fields.map(() => '?').join(',') + ')')
  for (const row of rows) {
    ensure(Object.keys(row).length === fields.length, 'schema')
    put.run(...fields.map((f) => row[f]))
  }
  // Compare every column after reinsertion, including raw draft JSON and all message IDs.
  const stored = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').iterate()
  for (const row of rows) {
    const actual = stored.next().value
    ensure(actual && fields.every((k) => actual[k] === row[k]), 'verification')
  }
  ensure(stored.next().done, 'verification')
}
function copyMessages(db, source, chats) {
  const query = source.prepare('SELECT * FROM idx.message ORDER BY rowid')
  const columns = query.columns().map((c) => c.name)
  const insert = db.prepare('INSERT INTO idx.message VALUES(' + columns.map(() => '?').join(',') + ')')
  let n = 0
  for (const row of query.iterate())
    if (chats.has(row.chat_id)) {
      insert.run(...columns.map((k) => row[k]))
      n++
    }
  const stored = db.prepare('SELECT * FROM idx.message ORDER BY rowid').iterate()
  for (const row of query.iterate())
    if (chats.has(row.chat_id)) {
      const actual = stored.next().value
      ensure(actual && columns.every((k) => row[k] === actual[k]), 'verification')
    }
  ensure(stored.next().done, 'verification')
  return n
}
function populate(dir, rows, source) {
  store(dir).close()
  const db = new DatabaseSync(join(dir, 'memory.sqlite'))
  try {
    db.prepare('ATTACH DATABASE ? AS idx').run(join(dir, 'sessions.sqlite'))
    db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON')
    for (const [name, values] of Object.entries(rows))
      copyRows(db, name === 'chat' ? 'idx.chat' : name, values)
    const chats = ids(rows.chat)
    const messages = copyMessages(db, source, chats)
    db.exec(`CREATE TABLE migration_scan(source TEXT PRIMARY KEY) STRICT;
      INSERT INTO migration_scan SELECT id FROM source`)
    for (const schema of ['main', 'idx']) {
      ensure(!db.prepare('PRAGMA ' + schema + '.foreign_key_check').get(), 'verification')
      ensure(
        db.prepare('PRAGMA ' + schema + '.integrity_check').get().integrity_check === 'ok',
        'verification',
      )
    }
    db.exec('COMMIT')
    return messages
  } finally {
    db.close()
  }
}
function claimOriginals(root, space, rows) {
  control(
    root,
    (reg) => {
      for (const c of rows.chat) {
        const key = 's-' + digest(c.id)
        reg.claim(key, space)
        reg.claim('at-' + digest(key + c.project), space)
      }
      for (const m of rows.memory) {
        reg.claim('m-' + digest(JSON.stringify([m.source, m.native_id])), space)
        if (m.native_id.startsWith('file:')) reg.claim('f-' + digest(m.native_id), space)
      }
      for (const e of rows.evidence) reg.claim('s-' + digest(e.sid), space)
    },
    true,
  )
}
// No HTTP route calls this function. Always build a fresh, offline target.
export function applyConfirmed(options, to) {
  const { built, state } = loadReview(options)
  ensure(state.confirmed && state.confirmed === state.version, 'not-confirmed')
  validateChoices(built.plan, state.choices, true)
  return checkSources(options, built, () =>
    checkedSnapshot(options.snapshot, (source, hashes) => {
      ensure(JSON.stringify(hashes) === JSON.stringify(built.hashes), 'stale')
      const parts = destinations.map((space) => subset(built, state.choices, space))
      for (const name of ['chat', 'memory', 'revision', 'delivery_item', ...revisionTables, ...memoryTables])
        ensure(parts.reduce((n, p) => n + p[name].length, 0) === built.data[name].length, 'coverage')
      ensure(
        new Set(parts.flatMap((p) => p.project.map((r) => r.id))).size === built.data.project.length,
        'coverage',
      )
      const parent = realpathSync(dirname(to))
      for (const dir of [
        options.source,
        options.snapshot,
        options.review,
        options.compare,
        options.compareSource,
      ].filter(Boolean)) {
        const src = realpathSync(dir)
        ensure(parent !== src && !parent.startsWith(src + sep), 'use-an-independent-directory')
      }
      mkdirSync(to, { mode: 0o700 })
      try {
        initialize(to)
        const report = {}
        for (const [index, space] of destinations.entries()) {
          const rows = parts[index]
          const messages = populate(spaceDir(to, space), rows, source)
          claimOriginals(to, space, rows)
          report[space] = {
            chats: rows.chat.length,
            messages,
            memories: rows.memory.length,
            revisions: rows.revision.length,
            drafts: rows.assessment_history.length,
            links: rows.evidence.length,
          }
        }
        ensure(report.work.messages + report.personal.messages === built.plan.counts.messages, 'coverage')
        writeFileSync(join(to, 'migration.json'), JSON.stringify({ plan: state.plan, report }), {
          flag: 'wx',
          mode: 0o600,
        })
        return report
      } catch (error) {
        rmSync(to, { recursive: true, force: true })
        throw error
      }
    }),
  )
}
