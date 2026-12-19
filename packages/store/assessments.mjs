import { tagsFor, strategies } from '../curator/categories.mjs'
import { randomUUID } from 'node:crypto'
import { redact } from '../ingest/read.mjs'
const requireValue = (ok) => {
  if (!ok) throw Error('Invalid or stale assessment')
}
function clean(value, max) {
  requireValue(typeof value === 'string' && value.trim() && value.length <= max)
  const text = value.trim()
  requireValue(redact(text) === text)
  return text
}
export const languages = ['zh-CN', 'en']
export function formatAssessment(input) {
  const { verdict, reason, variants } = input
  requireValue(['rewrite', 'skip', 'duplicate', 'check'].includes(verdict))
  const versions = {}
  if (verdict === 'rewrite') {
    for (const locale of languages) {
      const { title, body } = variants?.[locale] || {}
      versions[locale] = { title: clean(title, 160), body: clean(body, 4000) }
    }
    requireValue(versions['zh-CN'].body !== versions.en.body)
  } else requireValue(!variants || Object.keys(variants).length === 0)
  return { verdict, reason: clean(reason, 500), variants: versions }
}
export function assessments(sql, tx, batches, evidence) {
  // A manual note and its evidence can come from different collectors.
  const validLinks = (r) => evidence(r.id, r.project).every((e) => e.state === 'resolved')
  const pending = sql(`SELECT r.id,r.payload_hash AS hash,m.project,r.title,r.body,m.source
 FROM revision r JOIN scoped_memory m ON r.memory_id=m.id
 LEFT JOIN source s ON s.id=m.source
 LEFT JOIN source_variant v ON v.memory_id=m.id
 WHERE coalesce(v.selected,1)=1 AND m.active=1 AND m.kind IN ('native','manual') AND r.state='candidate' AND coalesce(s.failed,0)=0
 AND NOT EXISTS(SELECT 1 FROM memory_edit e WHERE e.revision_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM assessment a WHERE a.revision_id=r.id AND a.scope IS m.project AND a.payload_hash=r.payload_hash)
 ORDER BY m.source,r.id`)
  const reviewed = sql(`SELECT r.id,r.payload_hash AS hash,m.project,r.title,r.body,m.source,
    a.stamp,b.id AS batch,b.started,b.provider,b.model
    FROM batch_entry e JOIN review_batch b ON e.batch_id=b.id
    JOIN revision r ON r.id=e.revision_id AND e.current_id=r.id
    JOIN scoped_memory m ON m.id=r.memory_id AND m.project IS e.scope
    JOIN assessment a ON a.revision_id=r.id AND a.scope IS m.project AND a.payload_hash=r.payload_hash
    LEFT JOIN source s ON s.id=m.source
    LEFT JOIN source_variant v ON v.memory_id=m.id
    WHERE m.active=1 AND r.state='candidate' AND a.adopted IS NULL AND b.phase!='running'
    AND coalesce(s.failed,0)=0 AND coalesce(v.selected,1)=1
    AND NOT EXISTS(SELECT 1 FROM memory_edit x WHERE x.revision_id=r.id)
    AND NOT EXISTS(SELECT 1 FROM assessment_history h WHERE h.batch_id=b.id AND h.revision_id=r.id)
    AND (? IS NULL OR b.id=?) ORDER BY b.started DESC,b.rowid DESC,e.rowid`)
  const insert =
    sql(`INSERT INTO assessment(revision_id,payload_hash,scope,stamp,verdict,reason,variants,created)
 VALUES(?,?,?,?,?,?,?,?)`)
  const choose = sql('UPDATE assessment SET adopted=? WHERE revision_id=? AND stamp=?')
  const reference = sql(`SELECT r.id,r.title,r.body,r.payload_hash AS hash, r.state, m.project,
    CASE WHEN e.revision_id IS NOT NULL THEN 'edited' ELSE a.verdict END AS verdict, coalesce(e.variants,a.variants) AS variants,a.adopted,coalesce(c.conflict,0) AS conflict
    FROM revision r JOIN scoped_memory m ON r.memory_id=m.id
    LEFT JOIN memory_edit e ON e.revision_id=r.id
    LEFT JOIN assessment a ON a.revision_id=r.id AND a.scope IS m.project AND r.payload_hash=a.payload_hash
    LEFT JOIN curator_result c ON c.revision_id=a.revision_id
    LEFT JOIN source s ON s.id=m.source
    LEFT JOIN source_variant v ON v.memory_id=m.id
    WHERE coalesce(v.selected,1)=1 AND m.project IS ? AND m.active=1 AND m.kind IN ('native','manual')
      AND r.state IN ('confirmed','candidate') AND coalesce(s.failed,0)=0
      AND NOT EXISTS(SELECT 1 FROM memory_tag t WHERE t.revision_id=r.id AND t.tag='decision'
        AND NOT EXISTS(SELECT 1 FROM decision_detail d WHERE d.revision_id=r.id AND d.scope IS m.project
          AND d.stage IN ('adopted','implemented','verified')))
    ORDER BY r.created DESC,r.id`)
  const read = sql(`SELECT a.stamp,a.verdict,a.reason,a.variants,a.adopted,
    c.provider,c.model,c.reason_en,c.conflict,other.id AS related,other.title AS related_title
 FROM assessment a JOIN revision r ON a.revision_id=r.id AND a.payload_hash=r.payload_hash
 LEFT JOIN curator_result c ON c.revision_id=a.revision_id
 LEFT JOIN revision other ON other.id=c.related AND other.state IN ('candidate','confirmed')
 AND EXISTS(SELECT 1 FROM scoped_memory o WHERE o.id=other.memory_id AND o.active=1 AND o.project IS a.scope)
 WHERE r.id=? AND a.scope IS ?`)
  const stats =
    sql(`SELECT m.project,CASE WHEN EXISTS(SELECT 1 FROM assessment_strategy x WHERE x.revision_id=a.revision_id AND x.strategy='keep') THEN 'keep' WHEN EXISTS(SELECT 1 FROM memory_edit e WHERE e.revision_id=r.id) THEN 'edited' WHEN c.conflict=1 THEN 'conflict' ELSE coalesce(a.verdict,'new') END AS verdict,count(*) AS n
 FROM revision r JOIN scoped_memory m ON m.id=r.memory_id
 LEFT JOIN assessment a ON r.id=a.revision_id AND a.payload_hash=r.payload_hash AND a.scope IS m.project
 LEFT JOIN curator_result c ON c.revision_id=a.revision_id
 WHERE m.active=1 AND m.kind IN ('native','manual') AND r.state='candidate' GROUP BY 1,2`)
  function archive(from, next, entries) {
    const { runs, rows } = batches.report(from)
    requireValue(runs.some((r) => r.id === from && r.phase !== 'running'))
    const prior = new Map(rows.map((r) => [r.id, r]))
    const save = sql(`INSERT INTO assessment_history(batch_id,revision_id,next_batch,scope,snapshot)
      VALUES(?,?,?,?,?)`)
    const original = sql(
      'SELECT created,payload_hash FROM assessment WHERE revision_id=? AND stamp=? AND adopted IS NULL',
    )
    const retire = sql('DELETE FROM assessment WHERE revision_id=? AND stamp=? AND adopted IS NULL')
    for (const item of entries) {
      const r = prior.get(item.id)
      requireValue(
        r &&
          r.state === 'candidate' &&
          !r.edit &&
          !r.stale &&
          !r.broken &&
          (!r.conflict || r.preferred) &&
          r.project === item.project &&
          r.assessment &&
          r.assessment.stamp === item.stamp,
      )
      const old = original.get(item.id, item.stamp)
      requireValue(old && old.payload_hash === item.hash)
      const snapshot = {
        title: r.title,
        assessment: r.assessment,
        categories: r.categories,
        omissions: r.omissions,
        created: old.created,
        hash: item.hash,
      }
      save.run(from, r.id, next, r.project, JSON.stringify(snapshot))
      requireValue(retire.run(r.id, item.stamp).changes === 1)
      sql(`DELETE FROM memory_tag WHERE revision_id=? AND NOT (tag='decision' AND EXISTS (
        SELECT 1 FROM decision_detail d WHERE d.revision_id=memory_tag.revision_id))`).run(r.id)
      prior.delete(item.id)
    }
  }
  return {
    queue: (batch = null) => (batch === null ? pending.all() : reviewed.all(batch, batch)).filter(validLinks),
    reviewed: () => reviewed.all(null, null).filter(validLinks),
    references: (scope) => reference.all(scope).filter(validLinks),
    preferences: () =>
      JSON.parse(sql('SELECT preferences FROM curator_settings WHERE id=1').get()?.preferences || 'null'),
    configure: (prefs) =>
      sql('INSERT OR REPLACE INTO curator_settings VALUES(1,?)').run(JSON.stringify(prefs)),
    summary: () => stats.all(),
    get(r) {
      const a = read.get(r.id, r.project)
      if (!a) return null
      const strategy = sql('SELECT strategy FROM assessment_strategy WHERE revision_id=?').get(r.id)?.strategy
      if (strategy === 'keep') a.verdict = 'keep'
      if (strategy) a.strategy = strategy
      if (!a.provider)
        return {
          ...(strategy ? { strategy } : {}),
          stamp: a.stamp,
          verdict: a.verdict,
          reason: a.reason,
          adopted: a.adopted,
          variants: JSON.parse(a.variants),
        }
      return { ...a, verdict: a.conflict ? 'conflict' : a.verdict, variants: JSON.parse(a.variants) }
    },
    record(entries, curator = null, from = null) {
      requireValue(Array.isArray(entries) && entries.length > 0)
      return tx(() => {
        const batch =
          curator?.batch ||
          batches.begin(
            curator?.provider || (from ? 'reassessment' : 'offline'),
            curator?.model || '',
            '*',
            entries.length,
          )
        if (from) archive(from, batch, entries)
        const available = new Map(
          pending
            .all()
            .filter(validLinks)
            .map((r) => [r.id, r]),
        )
        for (const item of entries) {
          const row = available.get(item.id)
          requireValue(row && row.hash === item.hash && row.project === item.project)
          const conflict = !!(curator || from) && item.verdict === 'conflict'
          const keep = item.verdict === 'keep'
          const data = formatAssessment(conflict || keep ? { ...item, verdict: 'check' } : item)
          insert.run(
            row.id,
            row.hash,
            row.project,
            randomUUID(),
            data.verdict,
            data.reason,
            JSON.stringify(data.variants),
            Date.now(),
          )
          const tags = tagsFor(item)
          for (const tag of tags) sql('INSERT OR IGNORE INTO memory_tag VALUES(?,?)').run(row.id, tag)
          if (keep || item.strategy) {
            const strategy = keep ? 'keep' : item.strategy
            requireValue(
              strategies.includes(strategy) &&
                (strategy === 'keep') === keep &&
                (!row.project || strategy !== 'generalize'),
            )
            sql('INSERT INTO assessment_strategy VALUES(?,?)').run(row.id, strategy)
          }
          batches.add(batch, row, item.verdict)
          if (from && !curator) {
            if (conflict || data.verdict === 'duplicate') {
              requireValue(
                entries.some(
                  (peer) => peer.id === item.related && peer.id !== item.id && peer.project === item.project,
                ),
              )
            } else requireValue(!item.related)
            sql('INSERT INTO curator_result VALUES(?,?,?,?,?,?)').run(
              row.id,
              'reassessment',
              '',
              clean(item.reason_en, 500),
              item.related || null,
              Number(conflict),
            )
          } else if (curator) {
            const related = item.related
            if (conflict || data.verdict === 'duplicate') {
              const peer = reference.all(row.project).find((p) => p.id === related?.id)
              requireValue(
                peer &&
                  validLinks(peer) &&
                  peer.id !== row.id &&
                  peer.hash === related.hash &&
                  peer.state === related.state,
              )
            } else requireValue(!related)
            sql('INSERT INTO curator_result VALUES(?,?,?,?,?,?)').run(
              row.id,
              clean(curator.provider, 64),
              curator.model,
              clean(item.reason_en, 500),
              related?.id || null,
              Number(conflict),
            )
          }
          available.delete(row.id)
        }
        if (!curator?.batch) batches.end(batch, 'finished')
        return from ? { batch, assessed: entries.length } : entries.length
      })
    },
    decide(record, action, stamp, choice) {
      if (record.edit) {
        requireValue(!stamp && (action === 'rejected' || choice === 'edit'))
        return
      }
      const a = record.assessment
      if (!a) {
        requireValue(!stamp && !choice)
        return
      }
      requireValue(stamp === a.stamp)
      if (action === 'rejected') return
      requireValue(choice === 'original' || (choice === 'rewrite' && a.verdict === 'rewrite'))
      requireValue(choose.run(choice, record.id, stamp).changes === 1)
    },
    // Only an unresolved source's pending drafts can follow its initial user-selected binding.
    bindDrafts(origin, target) {
      sql(
        "UPDATE assessment_history SET scope=? WHERE scope=? AND revision_id IN (SELECT id FROM revision WHERE state='candidate')",
      ).run(target, origin)
      sql(
        "UPDATE decision_detail SET scope=? WHERE scope=? AND revision_id IN (SELECT id FROM revision WHERE state='candidate')",
      ).run(target, origin)
      sql(
        "UPDATE batch_entry SET scope=? WHERE scope=? AND current_id IN (SELECT id FROM revision WHERE state='candidate')",
      ).run(target, origin)
      const pending = sql(`SELECT a.revision_id FROM assessment a JOIN revision r ON r.id=a.revision_id
        JOIN memory m ON m.id=r.memory_id WHERE m.project=? AND a.scope=? AND a.adopted IS NULL
        AND r.state='candidate' AND a.payload_hash=r.payload_hash`).all(origin, origin)
      const move = sql('UPDATE assessment SET scope=?,stamp=? WHERE revision_id=?')
      for (const row of pending) move.run(target, randomUUID(), row.revision_id)
    },
    // Unbinding discards drafts and approvals tied to the old project.
    invalidate(origin) {
      sql(`DELETE FROM assessment_history WHERE revision_id IN
       (SELECT r.id FROM revision r JOIN memory m ON r.memory_id=m.id WHERE m.project=?)`).run(origin)
      sql(
        'UPDATE batch_entry SET scope=? WHERE current_id IN (SELECT r.id FROM revision r JOIN memory m ON m.id=r.memory_id WHERE m.project=?)',
      ).run(origin, origin)
      sql(
        'DELETE FROM memory_tag WHERE revision_id IN (SELECT r.id FROM revision r JOIN memory m ON m.id=r.memory_id WHERE m.project=? AND NOT EXISTS(SELECT 1 FROM memory_edit e WHERE e.revision_id=r.id))',
      ).run(origin)

      sql(
        'DELETE FROM memory_feedback WHERE revision_id IN (SELECT r.id FROM revision r JOIN memory m ON m.id=r.memory_id WHERE m.project=?)',
      ).run(origin)
      sql(`DELETE FROM assessment WHERE revision_id IN
       (SELECT r.id FROM revision r JOIN memory m ON r.memory_id=m.id WHERE m.project=?)`).run(origin)
    },
  }
}
