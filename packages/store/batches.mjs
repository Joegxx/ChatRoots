import { randomUUID } from 'node:crypto'

const check = (ok) => {
  if (!ok) throw Error('Batch changed or invalid selection')
}

export function batches(sql, tx, memories, decide) {
  const create = sql('INSERT INTO review_batch VALUES(?,?,?,?,?,NULL,?,?,NULL)')
  const put = sql('INSERT INTO batch_entry VALUES(?,?,?,?,?)')
  const finish = sql("UPDATE review_batch SET ended=?,phase=?,error=? WHERE id=? AND phase='running'")
  const find = sql('SELECT * FROM review_batch WHERE id=?')
  const groups = sql(
    'SELECT b.*,count(e.revision_id) AS done FROM review_batch b LEFT JOIN batch_entry e ON b.id=e.batch_id GROUP BY b.id ORDER BY b.started DESC,b.rowid DESC',
  )
  const items = sql(
    `SELECT e.*,r.state,m.active,m.project,h.next_batch,h.scope AS archive_scope,h.snapshot AS archived,p.snapshot AS previous
      FROM batch_entry e JOIN revision r ON r.id=e.current_id JOIN scoped_memory m ON m.id=r.memory_id
      LEFT JOIN assessment_history h ON h.batch_id=e.batch_id AND h.revision_id=e.revision_id
      LEFT JOIN assessment_history p ON p.next_batch=e.batch_id AND p.revision_id=e.revision_id AND p.scope IS m.project
      WHERE e.batch_id=? ORDER BY e.rowid`,
  )
  function begin(provider, model, scope, n) {
    const id = randomUUID()
    create.run(id, provider, model, scope, Date.now(), n, 'running')
    return id
  }
  function end(id, phase, error = null) {
    check(['finished', 'cancelled', 'failed', 'interrupted'].includes(phase))
    finish.run(Date.now(), phase, error, id)
  }
  function add(id, row, verdict) {
    const b = find.get(id)
    check(b?.phase === 'running' && (b.scope === '*' || b.scope === row.project))
    put.run(id, row.id, row.id, row.project, verdict)
  }
  function report(batch) {
    const runs = groups.all()
    const selected = batch || runs[0]?.id || 'pending'
    check(selected === 'pending' || runs.some((b) => b.id === selected))
    const counts = {},
      states = { confirmed: 0, rejected: 0, candidate: 0, other: 0 },
      rows = [],
      archives = []
    const grouped = new Map()
    const scopeRows = (scope) => {
      if (!grouped.has(scope)) {
        const records = memories(scope, scope === null ? 'global' : 'local')
        grouped.set(scope, new Map(records.map((r) => [r.id, r])))
      }
      return grouped.get(scope)
    }
    if (selected === 'pending') {
      const scopes = sql(
        "SELECT DISTINCT m.project FROM scoped_memory m JOIN revision r ON m.id=r.memory_id WHERE m.active=1 AND m.kind IN ('native','manual') AND r.state='candidate'",
      ).all()
      for (const { project } of scopes)
        for (const row of scopeRows(project).values()) {
          if (row.state === 'candidate' && ['native', 'manual'].includes(row.kind)) rows.push(row)
        }
    } else
      for (const item of items.all(selected)) {
        counts[item.verdict] = (counts[item.verdict] || 0) + 1
        if (!item.active || item.project !== item.scope) {
          states.other++
          continue
        }
        if (item.archived) {
          states.other++
          if (item.project === item.archive_scope)
            archives.push({
              ...JSON.parse(item.archived),
              id: item.revision_id,
              project: item.scope,
              nextBatch: item.next_batch,
            })
          continue
        }
        if (item.state === 'rejected') {
          states.rejected++
          continue
        }
        const row = scopeRows(item.project).get(item.current_id)
        if (row) rows.push(item.previous ? { ...row, previous: JSON.parse(item.previous) } : row)
        else states.other++
      }
    for (const r of rows) states[r.state]++
    return { runs, selected, counts, rows, states, archives }
  }
  function submit(batch, choices) {
    check(
      typeof batch === 'string' &&
        batch &&
        Array.isArray(choices) &&
        choices.length > 0 &&
        choices.length <= 500,
    )
    return tx(() => {
      const { rows } = report(batch)
      const current = new Map(rows.map((r) => [r.id, r]))
      for (const choice of choices) {
        const r = current.get(choice.id)
        check(r && r.state === 'candidate' && r.project === choice.project && r.reviewToken === choice.token)
        check((choice.stamp || null) === (r.assessment?.stamp || null))
        if (choice.action === 'confirmed') {
          check(r.eligible)
          check(
            (choice.choice === 'edit' && r.edit) ||
              (choice.choice === 'rewrite' && r.assessment?.verdict === 'rewrite') ||
              (choice.choice === 'original' && ['keep', 'rewrite'].includes(r.assessment?.verdict)),
          )
          if (choice.choice !== 'original' && r.omissions.length) check(choice.checkedDetails === true)
        } else check(choice.action === 'rejected')
        decide(r, choice.action, choice.stamp, choice.choice)
        current.delete(choice.id)
      }
      return { reviewed: choices.length }
    })
  }
  const last =
    sql(`SELECT id,total,provider,(SELECT count(*) FROM batch_entry e WHERE e.batch_id=b.id) AS done
 FROM review_batch b ORDER BY started DESC,rowid DESC LIMIT 1`)
  return { begin, add, end, report, submit, latest: () => last.get() || null }
}
