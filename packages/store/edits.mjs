import { randomUUID } from 'node:crypto'
import { redact } from '../ingest/read.mjs'
import { languages } from './assessments.mjs'
import { tagsFor } from '../curator/categories.mjs'

const ensure = (ok) => {
  if (!ok) throw Error('Invalid or stale edit')
}
function copy(value, limit) {
  ensure(typeof value === 'string' && value.trim() && value.length <= limit && redact(value) === value)
  return value.trim()
}
export function edits(sql, tx, memories) {
  const get = sql('SELECT variants FROM memory_edit WHERE revision_id=?')
  const active = sql("SELECT 1 FROM revision WHERE memory_id=? AND state='candidate'")
  const feedback = sql('SELECT value,rated FROM memory_feedback WHERE revision_id=? AND scope IS ?')
  const tags = sql('SELECT tag FROM memory_tag WHERE revision_id=? ORDER BY rowid')
  const decision = sql('SELECT topic,stage,rationale FROM decision_detail WHERE revision_id=? AND scope IS ?')
  const independent = sql('SELECT 1 FROM independent_edit WHERE revision_id=?')
  const history = sql(`SELECT id,state,title,body,created FROM revision WHERE memory_id=?
    AND NOT EXISTS (SELECT 1 FROM archived_edit a WHERE a.revision_id=revision.id AND a.scope IS NOT ?)
    ORDER BY created DESC,rowid DESC`)
  function selected(project, id) {
    const row = memories(project).find((r) => r.id === id)
    ensure(row && ['manual', 'native'].includes(row.kind) && row.project === project)
    return row
  }
  function decorate(r) {
    const draft = get.get(r.id)
    const values = tags.all(r.id).map((v) => v.tag)
    return {
      categories: values.length ? values : ['summary'],
      decision: decision.get(r.id, r.project) || null,
      independent: !!independent.get(r.id),
      edit: draft ? JSON.parse(draft.variants) : null,
      feedback: feedback.get(r.id, r.project) || null,
      newer: r.state === 'confirmed' && !!active.get(r.memory_id),
    }
  }
  return {
    decorate,
    history(project, id, getAssessment, evidence) {
      const row = selected(project, id)
      return history.all(row.memory_id, project).map((r) => {
        const { edit, categories, decision, independent } = decorate({
          ...r,
          project: row.project,
          memory_id: row.memory_id,
        })
        const a = getAssessment({ ...r, project: row.project })
        const links = evidence(r.id, project)
        return {
          ...r,
          categories,
          decision,
          independent,
          evidenceCount: links.length,
          broken: links.filter((e) => e.state !== 'resolved').length,
          variants: edit || a?.variants || {},
          choice: edit ? 'edit' : a?.adopted,
          edited: !!edit,
        }
      })
    },
    unbind(origin) {
      // The next assignment may point at a different repository. Keep local edits
      // in their original scope and restore the collected text as a fresh choice.
      sql(`INSERT OR IGNORE INTO archived_edit SELECT e.revision_id,b.target
        FROM memory_edit e JOIN revision r ON r.id=e.revision_id JOIN memory m ON m.id=r.memory_id
        JOIN binding b ON b.origin=m.project WHERE m.project=?`).run(origin)
      const changed = sql(`UPDATE revision SET state='superseded'
        WHERE state IN ('candidate','confirmed') AND id IN (SELECT revision_id FROM archived_edit)
        AND memory_id IN (SELECT id FROM memory WHERE project=?) RETURNING memory_id`).all(origin)
      const restore = sql(`UPDATE revision SET state='candidate' WHERE id=(
        SELECT r.id FROM revision r JOIN memory m ON m.id=r.memory_id
        WHERE m.id=? AND m.current_hash=r.payload_hash
          AND NOT EXISTS(SELECT 1 FROM memory_edit e WHERE e.revision_id=r.id)
          AND NOT EXISTS(SELECT 1 FROM revision other WHERE other.memory_id=m.id AND other.state='candidate')
        ORDER BY r.created DESC,r.rowid DESC LIMIT 1)`)
      for (const id of new Set(changed.map((r) => r.memory_id))) restore.run(id)
    },
    save(project, id, input) {
      return tx(() => {
        const { variants, state, stamp, token, detach, decision } = input
        const row = selected(project, id)
        ensure(
          row.state === state &&
            !row.newer &&
            !row.stale &&
            row.reviewToken === token &&
            (row.assessment?.stamp || null) === (stamp || null),
        )
        const values = tagsFor(input)
        ensure(variants && Object.keys(variants).length > 0)
        const output = {}
        for (const [lang, v] of Object.entries(variants)) {
          ensure(languages.includes(lang))
          output[lang] = { title: copy(v?.title, 180), body: copy(v?.body, 8000) }
        }
        if (detach) ensure(row.detachable)
        // A new local version preserves source identity. Rescanning an unchanged file is idempotent.
        if (row.state === 'candidate') sql("UPDATE revision SET state='superseded' WHERE id=?").run(id)
        const next = randomUUID()
        sql(
          "INSERT INTO revision SELECT ?,memory_id,NULL,title,body,payload_hash,'candidate',? FROM revision WHERE id=?",
        ).run(next, Date.now(), id)
        if (!detach)
          sql(
            'INSERT INTO evidence SELECT ?,source,sid,mid,role,digest FROM evidence WHERE revision_id=?',
          ).run(next, id)
        if (detach || row.independent) sql('INSERT INTO independent_edit VALUES(?,?)').run(next, Date.now())
        sql('INSERT INTO memory_edit VALUES(?,?,?)').run(next, id, JSON.stringify(output))
        for (const tag of values) sql('INSERT INTO memory_tag VALUES(?,?)').run(next, tag)
        if (values.includes('decision')) {
          ensure(
            decision &&
              ['proposed', 'adopted', 'implemented', 'verified', 'withdrawn'].includes(decision.stage),
          )
          sql('INSERT INTO decision_detail VALUES(?,?,?,?,?)').run(
            next,
            copy(decision.topic, 180),
            decision.stage,
            decision.rationale ? copy(decision.rationale, 1200) : '',
            project,
          )
        }
        if (row.state === 'candidate')
          sql(`UPDATE batch_entry SET current_id=? WHERE current_id=? AND scope IS ?
            AND NOT EXISTS(SELECT 1 FROM assessment_history h WHERE h.batch_id=batch_entry.batch_id
              AND h.revision_id=batch_entry.revision_id)`).run(next, id, project)
        return { id: next }
      })
    },
    rate(project, id, value) {
      tx(() => {
        const row = selected(project, id)
        ensure(row.state === 'confirmed')
        if (value === null) sql('DELETE FROM memory_feedback WHERE revision_id=?').run(id)
        else {
          ensure(['helpful', 'unhelpful', 'outdated'].includes(value))
          sql('INSERT OR REPLACE INTO memory_feedback VALUES(?,?,?,?)').run(
            id,
            row.project,
            value,
            Date.now(),
          )
        }
      })
    },
    copied(project, id) {
      const r = selected(project, id)
      ensure(r.usable)
      sql('INSERT INTO copy_event(revision_id,scope,copied) VALUES(?,?,?)').run(id, project, Date.now())
    },
  }
}
