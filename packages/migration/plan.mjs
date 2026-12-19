import { digest } from '../plugin-sdk/ids.mjs'
import { redact } from '../ingest/read.mjs'
import { checkedSnapshot, compareSnapshot, readRows, ensure } from './snapshot.mjs'

export const destinations = ['work', 'personal']
const shown = (value, limit = 110) => redact(value).replace(/\s+/g, ' ').trim().slice(0, limit)
const keyOf = (kind, id) => kind + ':' + id
const lookup = (rows) => new Map(rows.map((r) => [r.id, r]))
function signals(policy, source, path, text) {
  const hints = []
  const lower = text.toLowerCase()
  for (const space of destinations) {
    const spec = policy[space] || {}
    if (spec.sources?.includes(source)) hints.push([space, 'source'])
    if (spec.roots?.some((p) => p === path || path.startsWith(p + '/'))) hints.push([space, 'root'])
    const term = spec.terms?.find((word) => word.length > 1 && lower.includes(word.toLowerCase()))
    if (term) hints.push([space, 'term', shown(term, 40)])
  }
  return hints
}
function recommend(members) {
  const hints = members.flatMap((m) => m.hints)
  const sides = new Set(hints.map((h) => h[0]))
  const reason =
    sides.size === 2
      ? 'mixed'
      : hints.some((h) => h[1] === 'source')
        ? 'source'
        : hints.some((h) => h[1] === 'root')
          ? 'root'
          : hints.length
            ? 'term'
            : 'unknown'
  const target = sides.size === 2 ? 'work' : hints[0]?.[0] || ''
  return {
    target,
    reason,
    review: reason === 'mixed' || reason === 'unknown' || reason === 'term' || members.some((m) => m.missing),
  }
}

export function buildPlan({ snapshot, compare, policy = {} }) {
  return checkedSnapshot(snapshot, (db, hashes) => {
    const overlap = compareSnapshot(db, compare)
    const data = readRows(db)
    const projects = lookup(data.project),
      sources = lookup(data.source),
      revs = lookup(data.revision)
    const nodes = new Map(),
      parent = new Map()
    function find(id) {
      ensure(parent.has(id), 'missing-dependency')
      let root = id
      while (parent.get(root) !== root) root = parent.get(root)
      parent.set(id, root)
      return root
    }
    function link(a, b) {
      parent.set(find(a), find(b))
    }
    function add(kind, row, text, extra = {}) {
      const project = kind === 'project' ? row : projects.get(row.project)
      const id = keyOf(kind, row.id)
      const path = project?.path || ''
      nodes.set(id, {
        id,
        kind,
        raw: row.id,
        project: project?.id || null,
        path: path || project?.label || '',
        title: shown(row.title || row.label || ''),
        agent: sources.get(row.source)?.label || row.source || '',
        hints: signals(policy, row.source, path, text),
        excerpt: shown(text, 280),
        ...extra,
      })
      parent.set(id, id)
    }
    const userText = db.prepare(
      "SELECT body FROM idx.message WHERE chat_id=? AND role='user' ORDER BY ordinal",
    )
    const assessed = new Set(data.assessment.map((a) => a.revision_id))
    const versions = Map.groupBy(data.revision, (r) => r.memory_id)
    const history = Map.groupBy(data.assessment_history, (x) => x.revision_id)
    for (const c of data.chat) {
      const text = userText
        .all(c.id)
        .map((m) => m.body)
        .join('\n')
      add('chat', c, text, { messages: c.count, time: c.modified })
    }
    for (const m of data.memory) {
      const rows = versions.get(m.id)
      ensure(rows?.length, 'missing-revision')
      const r = rows.at(-1)
      add('memory', { ...m, title: r.title }, rows.map((v) => v.title + '\n' + v.body).join('\n'), {
        material: m.kind,
        versions: rows.length,
        approved: rows.filter((v) => v.state === 'confirmed').length,
        pending: rows.filter((v) => v.state === 'candidate' && assessed.has(v.id)).length,
        drafts: rows.reduce((n, v) => n + (history.get(v.id)?.length || 0), 0),
        links: 0,
      })
    }
    const used = new Set([...nodes.values()].map((m) => m.project))
    for (const p of data.project) if (!used.has(p.id)) add('project', p, '')
    const memoryOf = (rid) => keyOf('memory', revs.get(rid)?.memory_id)
    const originals = new Map()
    const together = (key, node) => {
      if (originals.has(key)) link(node, originals.get(key))
      else originals.set(key, node)
    }
    const lost = new Set(
      db
        .prepare(
          `SELECT revision_id,sid,mid FROM evidence e WHERE NOT EXISTS
      (SELECT 1 FROM idx.chat c WHERE c.id=e.sid AND c.source=e.source)
      OR (mid<>'' AND NOT EXISTS(SELECT 1 FROM idx.message m WHERE m.chat_id=e.sid AND m.id=e.mid AND m.digest IS e.digest AND m.role IS e.role))`,
        )
        .all()
        .map((e) => e.revision_id),
    )
    for (const e of data.evidence) {
      const m = memoryOf(e.revision_id),
        s = keyOf('chat', e.sid)
      nodes.get(m).links++
      if (lost.has(e.revision_id)) nodes.get(m).missing = true
      if (nodes.has(s)) link(m, s)
      else together('missing:' + e.sid, m)
    }
    for (const m of data.memory) {
      together(JSON.stringify([m.source, m.native_id]), keyOf('memory', m.id))
      if (m.native_id.startsWith('file:')) together(m.native_id, keyOf('memory', m.id))
    }
    for (const v of data.source_variant) together('variant:' + v.fingerprint, keyOf('memory', v.memory_id))
    for (const r of data.memory_edit) link(memoryOf(r.revision_id), memoryOf(r.parent_id))
    for (const r of data.batch_entry) link(memoryOf(r.revision_id), memoryOf(r.current_id))
    for (const r of data.curator_result) if (r.related) link(memoryOf(r.revision_id), memoryOf(r.related))
    for (const h of data.assessment_history) {
      const past = JSON.parse(h.snapshot)
      const related = past.assessment?.related ?? past.related
      if (typeof related === 'string' && revs.has(related)) link(memoryOf(h.revision_id), memoryOf(related))
    }
    const units = []
    const byKey = new Map(),
      previews = new Map()
    for (const members of Map.groupBy([...nodes.values()], (m) => find(m.id)).values()) {
      const id = digest(JSON.stringify(members.map((m) => m.id).sort()))
      for (const m of members) byKey.set(m.id, id)
      previews.set(
        id,
        members.map(({ excerpt, hints }) => ({ excerpt, hints })),
      )
      const group = members.find((m) => m.kind === 'chat') || members[0]
      const memory = members.filter((m) => m.kind === 'memory')
      const conflicts = new Set(
        data.source_variant
          .filter((v) => memory.some((m) => m.raw === v.memory_id))
          .map((v) => v.fingerprint),
      )
      units.push({
        id,
        group: group.path,
        ...recommend(members),
        conflicts: conflicts.size,
        members: members.map(({ id, raw, hints, excerpt, ...safe }) => safe),
      })
    }
    const id = digest(JSON.stringify([1, hashes, overlap, policy, units]))
    const counts = {
      chats: data.chat.length,
      messages: db.prepare('SELECT count(*) n FROM idx.message').get().n,
      memories: data.memory.length,
      revisions: data.revision.length,
      links: data.evidence.length,
      missing: lost.size,
      drafts: data.assessment_history.length,
      pending: data.revision.filter((r) => r.state === 'candidate' && assessed.has(r.id)).length,
      approved: data.revision.filter((r) => r.state === 'confirmed').length,
      conflicts: new Set(data.source_variant.map((r) => r.fingerprint)).size,
      projects: data.project.length,
      settings: data.curator_settings.length,
    }
    const plan = { id, counts, units, overlap }
    return { plan, data, hashes, byKey, previews }
  })
}
export function validateChoices(plan, choices, complete = false) {
  ensure(choices && typeof choices === 'object' && !Array.isArray(choices))
  const known = new Set(plan.units.map((r) => r.id))
  for (const [id, target] of Object.entries(choices))
    ensure(known.has(id) && (destinations.includes(target) || target === ''))
  if (complete) {
    ensure(
      !plan.overlap ||
        !Object.entries(plan.overlap).some(
          ([k, v]) => (k.startsWith('unmatched') || k === 'extraHistory') && v,
        ),
      'overlap',
    )
    for (const u of plan.units) ensure(destinations.includes(choices[u.id]), 'incomplete')
  }
}
