import { join } from 'node:path'
import { emit, files, localRule, projectRules, sqlite, transcript } from '../../packages/ingest/read.mjs'

export default {
  id: 'opencode',
  label: 'OpenCode',
  collect(ctx) {
    const root = ctx.paths.opencode,
      config = ctx.paths.openconfig
    sqlite(join(root, 'opencode.db'), (db, has) => {
      if (!['session', 'message', 'part'].every(has)) throw Error('Unknown OpenCode schema')
      // Text parts only. Keep the parent message ID so adding an attachment does not shift references.
      const rows = db.prepare(`SELECT m.id,m.time_created,p.data AS part,json_extract(m.data,'$.role') AS role
        FROM message m JOIN part p ON p.message_id=m.id AND p.session_id=m.session_id
        WHERE m.session_id=? AND json_valid(m.data) AND json_valid(p.data)
        AND json_extract(p.data,'$.type')='text' ORDER BY m.time_created,m.id,p.time_created,p.id`)
      for (const s of db.prepare('SELECT id,directory,title,time_updated FROM session').iterate()) {
        const messages = new Map()
        for (const r of rows.iterate(s.id)) {
          const part = JSON.parse(r.part)
          if (part.synthetic || part.ignored || typeof part.text !== 'string') continue
          const entry = messages.get(r.id) ?? { ...r, parts: [] }
          entry.parts.push(part.text)
          messages.set(r.id, entry)
        }
        const t = transcript()
        for (const r of messages.values()) t.push(r.role, r.parts.join('\n'), r.id, r.time_created)
        emit(ctx, s.id, ctx.project(s.directory, 'opencode-' + s.id), s.title, t.rows, s.time_updated)
      }
    })
    localRule(ctx, join(config, 'AGENTS.md'))
    for (const p of files(join(config, 'memory'), /\.md$/i, 1)) localRule(ctx, p, null, 'native')
    projectRules(ctx, ['AGENTS.md'])
  },
}
