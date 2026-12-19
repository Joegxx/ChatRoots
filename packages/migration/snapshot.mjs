import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lstatSync, readFileSync, openSync, readSync, closeSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { transfer } from '../store/transfer.mjs'

export function ensure(ok, code = 'invalid') {
  if (!ok) throw Error(code)
}
const files = ['memory.sqlite', 'sessions.sqlite']
export function hashFiles(dir) {
  return Object.fromEntries(
    files.map((name) => {
      const path = join(dir, name)
      ensure(lstatSync(path).isFile(), 'snapshot')
      const hash = createHash('sha256'),
        buf = Buffer.alloc(65536)
      const fd = openSync(path, 'r')
      try {
        let n
        while ((n = readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n))
      } finally {
        closeSync(fd)
      }
      return [name, hash.digest('hex')]
    }),
  )
}
export function withLegacy(dir, fn) {
  const db = new DatabaseSync(join(dir, files[0]), { readOnly: true })
  try {
    db.prepare('ATTACH DATABASE ? AS idx').run(pathToFileURL(join(dir, files[1])).href + '?mode=ro')
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=3000; BEGIN')
    db.prepare('SELECT (SELECT count(*) FROM revision),(SELECT count(*) FROM idx.chat)').get()
    for (const schema of ['main', 'idx']) {
      ensure(db.prepare('PRAGMA ' + schema + '.journal_mode').get().journal_mode === 'delete', 'journal')
      ensure(db.prepare('PRAGMA ' + schema + '.user_version').get().user_version === 2, 'schema')
      ensure(
        !db.prepare('SELECT 1 FROM ' + schema + ".sqlite_master WHERE name='space_identity'").get(),
        'scoped',
      )
    }
    return fn(db)
  } finally {
    db.close()
  }
}
// Read locks on both rollback-journal files prevent a commit between file copies.
// Do not open the source with store(), which initializes and upgrades tables.
export function backupLegacy(dir, target) {
  withLegacy(dir, () => transfer(dir, target, { snapshot: (copy) => copy() }))
}
export function checkedSnapshot(dir, fn) {
  const manifest = JSON.parse(readFileSync(join(dir, 'snapshot.json'), 'utf8'))
  return withLegacy(dir, (db) => {
    const hashes = hashFiles(dir)
    ensure(
      manifest.version === 1 && !manifest.space && files.every((n) => manifest.hashes[n] === hashes[n]),
      'snapshot',
    )
    for (const schema of ['main', 'idx']) {
      ensure(db.prepare('PRAGMA ' + schema + '.quick_check').get().quick_check === 'ok', 'integrity')
      ensure(!db.prepare('PRAGMA ' + schema + '.foreign_key_check').get(), 'integrity')
    }
    return fn(db, hashes)
  })
}
export function verifyLive(source, hashes, fn) {
  return withLegacy(source, () => {
    const live = hashFiles(source)
    ensure(
      files.every((n) => hashes[n] === live[n]),
      'stale',
    )
    return fn()
  })
}
export const revisionTables = [
  'evidence',
  'review_log',
  'assessment',
  'curator_result',
  'memory_edit',
  'archived_edit',
  'memory_type',
  'memory_feedback',
  'memory_tag',
  'decision_detail',
  'independent_edit',
  'copy_event',
  'batch_entry',
  'assessment_strategy',
  'assessment_history',
]
export const memoryTables = ['source_variant', 'proposal_origin']
const tables = [
  'project',
  'source',
  'memory',
  'revision',
  'binding',
  'curator_settings',
  'review_batch',
  'delivery_event',
  'delivery_item',
  'pinned_project',
  ...revisionTables,
  ...memoryTables,
]
export function readRows(db) {
  const present = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name)
  for (const name of present) ensure(tables.includes(name), 'schema')
  const data = Object.fromEntries(
    tables.map((name) => [
      name,
      present.includes(name) ? db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all() : [],
    ]),
  )
  data.chat = db.prepare('SELECT * FROM idx.chat ORDER BY rowid').all()
  return data
}
// Compare actual message IDs and content, not titles or paths. Never merge by guesswork.
export function compareSnapshot(db, other) {
  if (!other) return null
  return checkedSnapshot(other, (second, hashes) => {
    db.prepare('ATTACH DATABASE ? AS prior').run(
      pathToFileURL(join(other, 'sessions.sqlite')).href + '?mode=ro',
    )
    db.prepare('ATTACH DATABASE ? AS past').run(pathToFileURL(join(other, 'memory.sqlite')).href + '?mode=ro')
    const count = (sql) => db.prepare('SELECT count(*) n FROM ' + sql).get().n
    const result = {
      chats: count('prior.chat'),
      messages: count('prior.message'),
      memories: count('past.memory'),
      extended: count('prior.chat a JOIN idx.chat b ON a.id=b.id WHERE a.fingerprint<>b.fingerprint'),
      unmatchedProjects: count(
        'past.project a LEFT JOIN project b ON a.id=b.id WHERE b.id IS NULL OR a.path<>b.path',
      ),
      unmatchedIdentities: count(
        'past.memory a LEFT JOIN memory b ON a.id=b.id WHERE b.id IS NULL OR a.project IS NOT b.project OR a.native_id<>b.native_id OR a.source<>b.source OR a.kind<>b.kind',
      ),
      advanced: count(
        "past.revision a WHERE a.state='candidate' AND EXISTS (SELECT 1 FROM revision b WHERE b.memory_id=a.memory_id AND b.payload_hash=a.payload_hash AND b.state='confirmed')",
      ),
      unmatchedChats: count(
        'prior.chat a LEFT JOIN idx.chat b ON a.id=b.id WHERE b.id IS NULL OR a.project<>b.project OR a.source<>b.source',
      ),
      unmatchedMessages: count(
        'prior.message a LEFT JOIN idx.message b ON a.id=b.id WHERE b.id IS NULL OR a.chat_id<>b.chat_id OR a.digest<>b.digest OR a.role<>b.role OR a.body<>b.body OR a.sent<>b.sent',
      ),
      unmatchedMemories: count(
        'past.revision a WHERE NOT EXISTS (SELECT 1 FROM revision b WHERE b.memory_id=a.memory_id AND b.payload_hash=a.payload_hash AND b.body=a.body AND b.title=a.title)',
      ),
      unmatchedLinks: count(
        'past.evidence a JOIN past.revision r ON a.revision_id=r.id WHERE NOT EXISTS (SELECT 1 FROM evidence b JOIN revision v ON v.id=b.revision_id WHERE v.memory_id=r.memory_id AND b.sid=a.sid AND b.mid=a.mid AND b.source=a.source AND b.role IS a.role AND b.digest IS a.digest)',
      ),
      extraHistory: 0,
      hashes,
    }
    // A second installation with independent human decisions needs a separate plan.
    for (const name of [
      'review_log',
      'assessment',
      'assessment_history',
      'memory_edit',
      'memory_feedback',
      'binding',
      'source_variant',
      'memory_type',
      'memory_tag',
      'decision_detail',
      'delivery_item',
      'copy_event',
      'independent_edit',
      'proposal_origin',
      'batch_entry',
    ])
      if (second.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name))
        result.extraHistory += second.prepare('SELECT count(*) n FROM ' + name).get().n
    return result
  })
}
