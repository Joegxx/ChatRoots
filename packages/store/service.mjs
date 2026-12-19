import { delivery } from './delivery.mjs'
import { batches } from './batches.mjs'
import { omissions } from '../curator/categories.mjs'
import { edits } from './edits.mjs'
import { personalInsights } from './insights.mjs'
import { assessments, languages } from './assessments.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from '../plugin-sdk/ids.mjs'
import { redact } from '../ingest/read.mjs'
const must = (v) => {
  if (!v) throw Error('Invalid or stale request')
}
const valid = (s) => typeof s === 'string' && !!s.trim() && s.length <= 8000
const active = "r.state IN ('confirmed','candidate') AND m.active=1"
export function store(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'memory.sqlite'))
  const sql = (s) => db.prepare(s)
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA temp_store=MEMORY')
  sql('ATTACH DATABASE ? AS idx').run(join(dir, 'sessions.sqlite'))
  for (const name of ['main', 'idx']) {
    must([0, 2].includes(sql('PRAGMA ' + name + '.user_version').get().user_version))
    // Rollback journal mode keeps commits across attached databases together.
    db.exec('PRAGMA ' + name + '.journal_mode=DELETE; PRAGMA ' + name + '.synchronous=FULL')
  }
  const marker = join(dir, '.space')
  const space = existsSync(marker) ? readFileSync(marker, 'utf8') : undefined
  try {
    tx(() => {
      for (const name of ['main', 'idx']) {
        if (space) {
          must(['work', 'personal'].includes(space))
          if (sql('PRAGMA ' + name + '.user_version').get().user_version === 0) {
            db.exec('CREATE TABLE ' + name + '.space_identity(space TEXT PRIMARY KEY) STRICT')
            sql('INSERT INTO ' + name + '.space_identity VALUES(?)').run(space)
          }
          must(sql('SELECT space FROM ' + name + '.space_identity').get()?.space === space)
        } else must(!sql('SELECT 1 FROM ' + name + ".sqlite_master WHERE name='space_identity'").get())
      }
      db.exec(readFileSync(new URL('./001.sql', import.meta.url), 'utf8'))
    })
  } catch (error) {
    db.close()
    throw error
  }

  const batchStore = batches(sql, tx, memories, applyReview)
  const reviews = assessments(sql, tx, batchStore, evidence)
  const editor = edits(sql, tx, memories)
  function saveMemory(source, r) {
    must(['instruction', 'steering', 'native', 'manual'].includes(r.kind))
    const previous = sql('SELECT * FROM memory WHERE id=?').get(r.key)
    if (previous) {
      must(previous.project === r.project && previous.source === source)
      sql('UPDATE memory SET active=1,current_hash=? WHERE id=?').run(r.hash, r.key)
      if (previous.current_hash === r.hash && !r.version) return
    } else {
      sql('INSERT INTO memory VALUES(?,?,?,?,?,1,?)').run(r.key, r.project, source, r.kind, r.native, r.hash)
    }
    if (r.version) {
      const known = sql('SELECT id,payload_hash FROM revision WHERE memory_id=? AND version=?').get(
        r.key,
        r.version,
      )
      if (known) {
        must(known.payload_hash === r.hash)
        return known.id
      }
    }
    sql("UPDATE revision SET state='superseded' WHERE memory_id=? AND state='candidate'").run(r.key)
    const id = randomUUID()
    sql("INSERT INTO revision VALUES(?,?,?,?,?,?,'candidate',?)").run(
      id,
      r.key,
      r.version || null,
      r.title,
      r.body,
      r.hash,
      Date.now(),
    )
    const link = sql('INSERT INTO evidence VALUES(?,?,?,?,?,?)')
    for (const e of r.evidence) link.run(id, e.source, e.sid, e.mid || '', e.role, e.digest)
    return id
  }
  // The first rescan after a split must not silently prune historical data if
  // a profile was moved, the source was reset, or the routing is incomplete.
  const migrated = space && sql("SELECT 1 FROM sqlite_master WHERE name='migration_scan'").get()
  function preservesHistory(batch) {
    const sessions = new Map(batch.sessions.map((s) => [s.key, s]))
    const messages = sql('SELECT id,role,digest FROM idx.message WHERE chat_id=?')
    for (const old of sql('SELECT id,project,fingerprint FROM idx.chat WHERE source=?').iterate(batch.id)) {
      const row = sessions.get(old.id)
      if (!row || old.project !== row.project) return false
      if (old.fingerprint === row.fingerprint) continue
      const next = new Map(row.messages.map((m) => [m.id, m]))
      for (const msg of messages.iterate(old.id)) {
        const m = next.get(msg.id)
        if (!m || msg.role !== m.role || msg.digest !== digest(m.text)) return false
      }
    }
    const records = new Map(batch.memories.map((r) => [r.key, r]))
    for (const m of sql('SELECT id,current_hash FROM memory WHERE source=? AND active=1').iterate(batch.id))
      if (records.get(m.id)?.hash !== m.current_hash) return false
    return true
  }
  function publish(batch) {
    const { id, label, issues } = batch
    if (
      !batch.sessions.length &&
      !batch.deleted?.length &&
      sql('SELECT 1 FROM idx.chat WHERE source=? LIMIT 1').get(id)
    ) {
      issues['empty-snapshot'] = 1
    }
    if (Object.keys(issues).length) {
      // Keep the last successful snapshot. Do not interpret an incomplete scan as deletion.
      failure(id, label, issues)
      return false
    }
    return tx(() => {
      if (migrated && sql('SELECT 1 FROM migration_scan WHERE source=?').get(id)) {
        if (!preservesHistory(batch)) {
          issues['migration-history-changed'] = 1
          return false
        }
        sql('DELETE FROM migration_scan WHERE source=?').run(id)
      }
      const saveProject = sql(
        'INSERT INTO project VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,path=excluded.path',
      )
      for (const p of batch.projects) saveProject.run(p.id, p.label, p.path || '')
      const old = new Map(
        sql('SELECT id,fingerprint FROM idx.chat WHERE source=?')
          .all(id)
          .map((r) => [r.id, r.fingerprint]),
      )
      const del = sql('DELETE FROM idx.chat WHERE id=? AND source=?')
      const insert = sql('INSERT INTO idx.chat VALUES(?,?,?,?,?,?,?,?)')
      const message = sql('INSERT INTO idx.message VALUES(?,?,?,?,?,?,?)')
      for (const s of batch.sessions) {
        const existing = old.get(s.key)
        old.delete(s.key)
        if (s.cached) {
          must(existing === s.fingerprint)
          continue
        }
        if (existing === s.fingerprint) {
          sql('UPDATE idx.chat SET file_stamp=?,modified=? WHERE id=?').run(s.stamp || null, s.time, s.key)
          continue
        }
        del.run(s.key, id)
        insert.run(s.key, s.project, id, s.title, s.time, s.fingerprint, s.messages.length, s.stamp || null)
        for (const [i, m] of s.messages.entries()) {
          must(['user', 'assistant'].includes(m.role))
          message.run(m.id, s.key, i, m.role, m.text, m.time, digest(m.text))
        }
      }
      for (const key of old.keys()) {
        if (batch.requireDeletion && !batch.deleted.includes(key))
          throw Error('Incomplete authoritative index')
        del.run(key, id)
      }
      sql('UPDATE memory SET active=0 WHERE source=?').run(id)
      const prior = new Map(
        sql('SELECT v.* FROM source_variant v JOIN memory m ON m.id=v.memory_id WHERE m.source=?')
          .all(id)
          .map((v) => [v.memory_id, v]),
      )
      sql('DELETE FROM source_variant WHERE memory_id IN (SELECT id FROM memory WHERE source=?)').run(id)
      const putVariant = sql('INSERT INTO source_variant VALUES(?,?,?)')
      for (const r of batch.memories) {
        saveMemory(id, r)
        if (r.conflict) {
          const old = prior.get(r.key)
          putVariant.run(r.key, r.conflict, old?.fingerprint === r.conflict ? old.selected : 0)
        }
      }
      sql("INSERT OR REPLACE INTO source VALUES(?,?,?,'{}',0)").run(id, label, Date.now())
      return true
    })
  }
  function failure(id, label, issues) {
    sql(
      'INSERT INTO source VALUES(?,?,NULL,?,1) ON CONFLICT(id) DO UPDATE SET issues=excluded.issues,failed=1',
    ).run(id, label, JSON.stringify(issues))
  }
  function cache(source) {
    const data = sql(
      'SELECT id,project,file_stamp,fingerprint FROM idx.chat WHERE source=? AND file_stamp IS NOT NULL',
    ).all(source)
    return new Map(data.map((r) => [r.file_stamp, r]))
  }
  const check = (p) => must(typeof p === 'string' && p && sql('SELECT 1 FROM project WHERE id=?').get(p))
  function catalog() {
    const projects = sql(`SELECT p.id,p.label AS name,p.path,
      (SELECT count(*) FROM scoped_chat c WHERE c.project=p.id) AS chats,
      (SELECT count(*) FROM scoped_memory m WHERE m.project=p.id AND m.active=1) AS records
      FROM project p WHERE chats+records>0 OR p.id IN (SELECT project FROM pinned_project) ORDER BY chats DESC,p.label,p.id`).all()
    const sources = sql(`SELECT s.*,(SELECT count(*) FROM scoped_chat c WHERE c.source=s.id) AS sessions,
      (SELECT coalesce(sum(count),0) FROM scoped_chat c WHERE c.source=s.id) AS messages,
      (SELECT count(*) FROM scoped_memory m WHERE m.source=s.id AND active=1 AND kind='native') AS memories,
      (SELECT count(*) FROM scoped_memory m WHERE m.source=s.id AND active=1 AND kind IN ('instruction','steering')) AS rules
      FROM source s ORDER BY id`).all()
    const rows = sql(`SELECT project,source,count(*) AS n FROM scoped_chat GROUP BY project,source`).all()
    const records = sql(
      `SELECT project,source,count(*) AS n FROM scoped_memory WHERE active=1 AND kind='native' GROUP BY project,source`,
    ).all()
    for (const p of projects) {
      p.distribution = sources
        .map(({ id }) => ({
          source: id,
          sessions: rows.find((r) => r.source === id && r.project === p.id)?.n || 0,
          memories: records.find((r) => r.source === id && r.project === p.id)?.n || 0,
        }))
        .filter((r) => r.sessions || r.memories)
    }
    const bindings = sql(
      `SELECT b.origin, b.target, p.label FROM binding b JOIN project p ON p.id=b.origin`,
    ).all()
    const globalRows = memories(null).filter((m) => ['native', 'manual'].includes(m.kind))
    const globalCounts = {
      total: globalRows.length,
      approved: globalRows.filter((r) => r.state === 'confirmed').length,
      usable: globalRows.filter((r) => r.usable).length,
    }
    return {
      projects,
      sources,
      bindings,
      reviewSummary: reviews.summary(),
      globalCounts,
      latestBatch: batchStore.latest(),
    }
  }
  function bind(origin, target) {
    check(origin)
    must(origin.startsWith('u-'))
    tx(() => {
      if (target === null) {
        editor.unbind(origin)
        reviews.invalidate(origin)
        must(sql('DELETE FROM binding WHERE origin=?').run(origin).changes === 1)
        // A later binding might point to a different project. Never inherit old approval.
        sql(`UPDATE revision SET state=CASE WHEN EXISTS (
           SELECT 1 FROM revision n WHERE n.memory_id=revision.memory_id AND n.state='candidate'
        ) THEN 'superseded' ELSE 'candidate' END WHERE state='confirmed'
         AND memory_id IN (SELECT id FROM memory WHERE project=?)`).run(origin)
      } else {
        check(target)
        must(target.startsWith('p-') && catalog().projects.some((p) => p.id === target && p.path))
        must(catalog().projects.some((p) => p.id === origin))
        sql('INSERT INTO binding(origin,target) VALUES(?,?)').run(origin, target)
        reviews.bindDrafts(origin, target)
      }
    })
  }
  const getLinks = sql(`SELECT e.source,e.sid,e.mid,e.role,e.digest,c.id AS found,c.title,c.project,
    b.role AS current_role,b.digest AS current_digest,s.failed
    FROM evidence e LEFT JOIN scoped_chat c ON e.sid=c.id AND e.source=c.source
    LEFT JOIN idx.message b ON b.chat_id=c.id AND b.id=e.mid
    LEFT JOIN source s ON s.id=e.source WHERE e.revision_id=? ORDER BY e.sid,e.mid`)
  function evidence(id, project) {
    return getLinks.all(id).map((e) => {
      if (e.failed) return { state: 'unresolved' }
      if (!e.found) return { state: 'missing' }
      if (project !== null && e.project !== project) return { state: 'unresolved' }
      if (e.mid && e.current_digest === null) return { state: 'missing' }
      if (e.mid && (e.current_role !== e.role || e.current_digest !== e.digest)) return { state: 'changed' }
      return { state: 'resolved', session: e.sid, message: e.mid || null, title: e.title, source: e.source }
    })
  }
  function memories(project, scope = 'both') {
    if (project !== null) check(project)
    const rows =
      sql(`SELECT r.id,r.memory_id,r.body,r.title,r.state,r.created,m.kind,m.project,m.source AS source_id,
      coalesce(s.failed,0) AS stale,v.fingerprint AS conflict,v.selected AS preferred,o.channel AS origin
      FROM revision r JOIN scoped_memory m ON m.id=r.memory_id
      LEFT JOIN source_variant v ON v.memory_id=m.id LEFT JOIN proposal_origin o ON o.memory_id=m.id
      LEFT JOIN source s ON s.id=m.source WHERE ${active}
      AND ((m.project=? AND ?!='global') OR (m.project IS NULL AND ?!='local'))
      ORDER BY m.project IS NULL,CASE m.kind WHEN 'native' THEN 0 WHEN 'manual' THEN 1 ELSE 2 END,r.created DESC,r.id`).all(
        project,
        scope,
        scope,
      )
    return rows.map((r) => {
      const global = r.project === null
      const links = evidence(r.id, r.project)
      // Global records may refer to a specific source session. Hide that link in other projects.
      const visible = global
        ? evidence(r.id, project).filter((e) => e.state === 'resolved' && project !== null)
        : links
      const a = reviews.get(r),
        details = editor.decorate(r)
      const broken = links.filter((e) => e.state !== 'resolved')
      const detachable =
        !r.stale &&
        !r.project?.startsWith('u-') &&
        broken.length > 0 &&
        broken.every((e) => ['missing', 'changed'].includes(e.state))
      const reviewToken = digest(
        JSON.stringify([r.id, r.state, r.project, a?.stamp, links, r.stale, r.conflict, r.preferred]),
      )
      const eligible =
        !r.stale &&
        (!r.conflict || r.preferred === 1) &&
        ['native', 'manual'].includes(r.kind) &&
        !broken.length &&
        (global || !project.startsWith('u-'))
      const usable =
        r.state === 'confirmed' &&
        details.feedback?.value !== 'outdated' &&
        eligible &&
        (!details.categories.includes('decision') ||
          ['adopted', 'implemented', 'verified'].includes(details.decision?.stage))
      const omitted = omissions(r, details.edit || (a?.adopted !== 'original' ? a?.variants : null))
      return {
        ...r,
        evidence: visible,
        assessment: a,
        ...details,
        reviewToken,
        detachable,
        omissions: omitted,
        evidenceCount: links.length,
        broken: broken.length,
        missing: broken.some((e) => e.state === 'missing'),
        eligible,
        usable,
      }
    })
  }
  function sessions(project, query = '', source = '') {
    check(project)
    must(typeof query === 'string' && query.length <= 256 && typeof source === 'string')
    return sql(`SELECT c.id,c.title,c.modified,c.source,c.count FROM scoped_chat c WHERE c.project=? AND (?='' OR c.source=?)
      AND (?='' OR instr(lower(c.title),lower(?)) OR EXISTS
       (SELECT 1 FROM idx.message b WHERE b.chat_id=c.id AND instr(lower(b.body),lower(?))))
      ORDER BY c.modified DESC,c.source,c.id`).all(project, source, source, query, query, query)
  }
  const one = sql(`SELECT b.id AS uuid,b.body AS text,b.role,b.sent,b.digest,c.source,c.title,s.failed
    FROM idx.message b JOIN scoped_chat c ON b.chat_id=c.id JOIN source s ON s.id=c.source WHERE c.project=? AND c.id=? AND b.id=?`)
  function thread(project, id) {
    check(project)
    must(sql('SELECT 1 FROM scoped_chat WHERE project=? AND id=?').get(project, id))
    return sql(
      'SELECT id AS uuid,role,body AS text,sent FROM idx.message WHERE chat_id=? ORDER BY ordinal',
    ).all(id)
  }
  function context(project, language = 'zh-CN') {
    if (project !== null) check(project)
    must(languages.includes(language))
    return memories(project)
      .filter((m) => m.usable)
      .map(({ id, body, project, assessment, edit }) => {
        if (edit) {
          const lang = edit[language] ? language : Object.keys(edit)[0]
          return { id, project, body: edit[lang].body, language: lang }
        }
        const variant = assessment?.adopted === 'rewrite' ? assessment.variants[language] : null
        return variant ? { id, project, body: variant.body, language } : { id, project, body }
      })
  }
  function review(project, id, action, stamp, choice, token) {
    return tx(() => {
      const r = memories(project).find((m) => m.id === id)
      must(r && r.project === project && (!token || r.reviewToken === token))
      applyReview(r, action, stamp, choice)
    })
  }
  function applyReview(r, action, stamp, choice) {
    must(['confirmed', 'rejected'].includes(action))
    const { id } = r
    must(r.state === 'candidate' && ['native', 'manual'].includes(r.kind))
    reviews.decide(r, action, stamp, choice)
    if (action === 'confirmed') {
      must(r.eligible)
      sql("UPDATE revision SET state='superseded' WHERE memory_id=? AND state='confirmed'").run(r.memory_id)
    }
    must(sql("UPDATE revision SET state=? WHERE id=? AND state='candidate'").run(action, id).changes === 1)
    sql('INSERT INTO review_log(revision_id,action,reviewed_at) VALUES(?,?,?)').run(id, action, Date.now())
  }
  function note(project, session, message, body, asDecision = false) {
    check(project)
    must(valid(body))
    return tx(() => {
      const r = one.get(project, session, message)
      must(r && !r.failed && !project.startsWith('u-'))
      const key = randomUUID()
      const id = saveMemory('manual', {
        key,
        native: key,
        kind: 'manual',
        project,
        title: r.title,
        body: redact(body.trim()),
        hash: digest(body),
        evidence: [{ source: r.source, sid: session, mid: message, role: r.role, digest: r.digest }],
      })
      if (asDecision === true) sql('INSERT INTO memory_tag VALUES(?,?)').run(id, 'decision')
      return id
    })
  }
  // A user can supplement a pending project candidate with a verified local citation.
  // Once approved the record is immutable. Existing evidence uses a unique key.
  function link(project, id, session, message) {
    check(project)
    tx(() => {
      const rev = memories(project, 'local').find((m) => m.id === id)
      const msg = one.get(project, session, message)
      must(rev?.state === 'candidate' && rev.eligible && msg && !msg.failed)
      sql('INSERT OR IGNORE INTO evidence VALUES(?,?,?,?,?,?)').run(
        id,
        msg.source,
        session,
        message,
        msg.role,
        msg.digest,
      )
    })
  }
  return {
    delivery: delivery(sql, tx, memories, saveMemory),
    selectVariant(id, project, token) {
      tx(() => {
        const r = memories(project).find((m) => m.id === id && m.project === project)
        must(r && !r.stale && r.conflict && r.reviewToken === token)
        sql(
          'UPDATE source_variant SET selected=(memory_id=?) WHERE fingerprint=? AND memory_id IN (SELECT id FROM scoped_memory WHERE project IS ?)',
        ).run(r.memory_id, r.conflict, project)
      })
    },
    pinProject({ id, label, path }) {
      tx(() => {
        sql('INSERT OR IGNORE INTO project VALUES(?,?,?)').run(id, label, path)
        sql('INSERT OR IGNORE INTO pinned_project VALUES(?)').run(id)
      })
    },
    snapshot: tx,
    bind,
    publish,
    failure,
    cache,
    catalog,
    sessions,
    thread,
    memories,
    review,
    report: batchStore.report,
    reviewBatch: batchStore.submit,
    copied: editor.copied,
    edit: editor.save,
    feedback: editor.rate,
    history: (project, id) => editor.history(project, id, reviews.get, evidence),
    insights: (options) => personalInsights(sql, memories, reviews.get, editor.decorate, evidence, options),
    pendingAssessments: reviews.queue,
    reviewed: reviews.reviewed,
    assess: (entries) => reviews.record(entries),
    reassess: (batch, entries) => {
      must(typeof batch === 'string' && batch.length > 0 && batch !== 'pending')
      return reviews.record(entries, null, batch)
    },
    curator: {
      begin: batchStore.begin,
      end: batchStore.end,
      preferences: reviews.preferences,
      configure: reviews.configure,
      references: reviews.references,
      submit: (candidate, provider, from) => reviews.record([candidate], provider, from),
    },
    note,
    link,
    context,
    close: () => db.close(),
  }
}
