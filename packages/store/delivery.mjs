import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { homedir } from 'node:os'
import { realpathSync, statSync, existsSync } from 'node:fs'
import { digest } from '../plugin-sdk/ids.mjs'
import { redact } from '../ingest/read.mjs'
import { tagsFor } from '../curator/categories.mjs'

function ensure(ok) {
  if (!ok) throw Error('Invalid scope or input')
}

// The host selects a root once. An MCP call cannot supply a path or switch projects.
export function delivery(sql, tx, memories, saveMemory) {
  function projectFor(path) {
    let root = realpathSync(resolve(path))
    ensure(statSync(root).isDirectory())
    const known = sql("SELECT 1 FROM project WHERE id=? AND path<>''")
    while (root !== dirname(root) && root !== homedir()) {
      const id = 'p-' + digest(root).slice(0, 24)
      if (known.get(id)) return id
      if (existsSync(resolve(root, '.git'))) break
      root = dirname(root)
    }
    throw Error('Unknown project. Sync this directory first or explicitly use --global.')
  }
  function active(project, language, includeGlobal) {
    ensure(['zh-CN', 'en'].includes(language))
    const rows = memories(project, project === null ? 'global' : includeGlobal ? 'both' : 'local')
    return rows
      .filter((r) => r.usable)
      .map((r) => {
        const versions = r.edit || (r.assessment?.adopted === 'rewrite' ? r.assessment.variants : null)
        const lang = versions ? (versions[language] ? language : Object.keys(versions)[0]) : 'original'
        const { title, body } = versions?.[lang] || r
        return {
          id: r.id,
          scope: r.project === null ? 'global' : 'project',
          title,
          body,
          language: lang,
          categories: r.categories,
        }
      })
  }
  function retrieve(project, channel, { query = '', language = 'zh-CN', budget = 6000, limit = 12 } = {}) {
    ensure(['cli', 'mcp', 'hook'].includes(channel))
    ensure(
      typeof query === 'string' &&
        query.length <= 256 &&
        Number.isInteger(budget) &&
        budget >= 1 &&
        budget <= 64000,
    )
    ensure(Number.isInteger(limit) && limit >= 1 && limit <= 100)
    return tx(() => {
      const terms = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))]
      const ranked = active(project, language, true)
        .map((item) => {
          const title = item.title.toLowerCase(),
            body = item.body.toLowerCase()
          const score = terms.reduce((n, t) => n + (title.includes(t) ? 3 : body.includes(t) ? 1 : 0), 0)
          return { item, score }
        })
        .filter((r) => !terms.length || r.score > 0)
      ranked.sort(
        (a, b) =>
          b.score - a.score || Number(b.item.scope === 'project') - Number(a.item.scope === 'project'),
      )
      const items = []
      let used = 0
      for (const { item } of ranked) {
        // Budget the whole serialized item. Never truncate a condition or exception.
        const cost = JSON.stringify(item).length + 1
        if (used + cost > budget) continue
        items.push(item)
        used += cost
        if (items.length === limit) break
      }
      const event = randomUUID()
      sql('INSERT INTO delivery_event VALUES(?,?,?,?,0,?)').run(
        event,
        project,
        channel,
        ranked.length,
        Date.now(),
      )
      const link = sql('INSERT INTO delivery_item VALUES(?,?,?)')
      for (const item of items) link.run(event, item.id, item.scope === 'global' ? null : project)
      return { event, result: { items, used, omitted: ranked.length - items.length } }
    })
  }
  function propose(project, channel, entries) {
    ensure(['cli', 'mcp', 'import'].includes(channel))
    ensure(Array.isArray(entries) && entries.length > 0 && entries.length <= 500)
    if (project !== null)
      ensure(project.startsWith('p-') && sql("SELECT 1 FROM project WHERE id=? AND path<>''").get(project))
    return tx(() =>
      entries.map((item) => {
        const { title, body } = item
        ensure(typeof title === 'string' && title.trim() && title.length <= 180 && !/[\r\n]/.test(title))
        ensure(typeof body === 'string' && body.trim() && body.length <= 8000)
        ensure(redact(body) === body && redact(title) === title)
        const key = randomUUID()
        const id = saveMemory('manual', {
          key,
          native: key,
          kind: 'manual',
          project,
          title: title.trim(),
          body: body.trim(),
          hash: digest(JSON.stringify([title.trim(), body.trim()])),
          evidence: [],
        })
        for (const tag of tagsFor(item)) sql('INSERT INTO memory_tag VALUES(?,?)').run(id, tag)
        sql('INSERT INTO proposal_origin VALUES(?,?)').run(key, channel)
        return id
      }),
    )
  }
  return {
    projectFor,
    retrieve,
    propose,
    emitted: (event) => sql('UPDATE delivery_event SET emitted=1 WHERE id=?').run(event),
    exportEntries: (project, language) =>
      tx(() =>
        active(project, language, false).map(({ title, body, categories }) => ({ title, body, categories })),
      ),
    activity: () =>
      sql(`SELECT e.channel,count(DISTINCT e.id) AS searches,
      count(CASE WHEN e.emitted THEN i.revision_id END) AS delivered,max(e.created) AS latest
      FROM delivery_event e LEFT JOIN delivery_item i ON e.id=i.event_id GROUP BY e.channel ORDER BY latest DESC`).all(),
  }
}
