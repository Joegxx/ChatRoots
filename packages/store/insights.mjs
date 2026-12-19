// Only explicit revisions, human reviews and measured events contribute to these views.
export function personalInsights(
  sql,
  memories,
  assessment,
  decorate,
  evidence,
  { project = '*', source = '', days = 30 } = {},
) {
  if (![7, 30, 90, 180, 365].includes(days) || typeof project !== 'string' || typeof source !== 'string')
    throw Error('Invalid filters')
  const start = Date.now() - days * 86400000
  const scope = project || null
  const scopes =
    project === '*'
      ? [
          null,
          ...sql('SELECT DISTINCT project FROM scoped_memory WHERE project IS NOT NULL AND active=1')
            .all()
            .map((x) => x.project),
        ]
      : [scope]
  const copies = sql('SELECT count(*) AS n FROM copy_event WHERE revision_id=? AND scope IS ? AND copied>=?')
  const delivered = sql(`SELECT count(*) AS n FROM delivery_item i JOIN delivery_event e ON e.id=i.event_id
      WHERE i.revision_id=? AND i.scope IS ? AND e.emitted=1 AND e.created>=?`)
  const records = []
  for (const key of scopes) {
    for (const r of memories(key, key === null ? 'global' : 'local')) {
      if (!['native', 'manual'].includes(r.kind) || (source && r.source_id !== source)) continue
      const { id, state, feedback } = r
      const variants = r.edit || (r.assessment?.adopted === 'rewrite' ? r.assessment.variants : null)
      const titles = Object.fromEntries(Object.entries(variants || {}).map(([k, v]) => [k, v.title]))
      const n = copies.get(id, key, start).n
      records.push({
        id,
        project: key,
        source: r.source_id,
        state,
        feedback,
        usable: r.usable,
        titles,
        title: r.title.slice(0, 120),
        copies: n,
        delivered: delivered.get(id, key, start).n,
        linked: r.evidenceCount > 0,
        broken: r.broken,
        missing: r.missing,
        independent: r.independent,
        stale: r.stale,
        categories: r.categories,
        stage: r.decision?.stage,
      })
    }
  }
  const approved = records.filter((r) => r.state === 'confirmed')
  const total = (fn) => approved.filter(fn).length
  const counts = {
    approved: approved.length,
    pending: records.length - approved.length,
    usable: total((r) => r.usable),
    withEvidence: total((r) => r.linked && !r.broken),
    broken: total((r) => r.broken > 0),
    copied: total((r) => r.copies > 0),
    delivered: approved.reduce((n, r) => n + r.delivered, 0),
    copies: approved.reduce((sum, r) => sum + r.copies, 0),
    helpful: total((r) => r.feedback?.value === 'helpful'),
    unhelpful: total((r) => r.feedback?.value === 'unhelpful'),
    outdated: total((r) => r.feedback?.value === 'outdated'),
  }
  const log = sql(`SELECT l.action,count(*) AS n FROM review_log l JOIN revision r ON r.id=l.revision_id
   JOIN scoped_memory m ON m.id=r.memory_id WHERE (?='*' OR m.project IS ?) AND (?='' OR m.source=?)
   AND l.reviewed_at>=? GROUP BY l.action`).all(project, scope, source, source, start)
  const events = sql(`SELECT r.id,r.memory_id,r.title,r.body,r.state,m.project,m.active,m.source,r.created,
   (SELECT max(reviewed_at) FROM review_log WHERE revision_id=r.id AND action='confirmed') AS approved
   FROM memory_tag t JOIN revision r ON r.id=t.revision_id JOIN scoped_memory m ON r.memory_id=m.id
   WHERE t.tag='decision' AND (?='*' OR m.project IS ?) AND (?='' OR m.source=?)
     AND NOT EXISTS (SELECT 1 FROM archived_edit a WHERE a.revision_id=r.id AND a.scope IS NOT m.project)
     AND (r.state IN ('candidate','confirmed') OR (r.state='superseded' AND approved IS NOT NULL))
     AND (m.active=1 OR approved IS NOT NULL)
   ORDER BY coalesce(approved,r.created) DESC,r.rowid DESC`).all(project, scope, source, source)
  const decisions = events.map((r) => {
    const { decision, edit } = decorate(r)
    const a = assessment(r)
    const variants = edit || (a?.adopted !== 'original' && a?.variants) || {}
    const links = evidence(r.id, r.project)
    return {
      id: r.id,
      memory: r.memory_id,
      project: r.project,
      source: r.source,
      state: r.state,
      active: r.active,
      topic: decision?.topic || r.title,
      stage: decision?.stage || 'proposed',
      rationale: decision?.rationale || '',
      at: r.state === 'candidate' ? r.created : r.approved || r.created,
      approved: r.state !== 'candidate' && !!r.approved,
      variants,
      title: r.title,
      body: r.body,
      links: r.project ? links : [],
      broken: links.some((e) => e.state !== 'resolved'),
    }
  })
  return { counts, records, decisions, days, log: Object.fromEntries(log.map((x) => [x.action, x.n])) }
}
