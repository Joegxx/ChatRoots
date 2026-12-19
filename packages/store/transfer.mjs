import { DatabaseSync } from 'node:sqlite'
import {
  copyFileSync,
  constants,
  mkdirSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  chmodSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const names = ['memory.sqlite', 'sessions.sqlite']
function check(ok) {
  if (!ok) throw Error('Invalid or incomplete snapshot')
}
function inspect(dir, space) {
  const hashes = {}
  for (const name of names) {
    const file = join(dir, name)
    check(lstatSync(file).isFile())
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      db.exec('PRAGMA trusted_schema=OFF')
      const stamped = db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='space_identity' AND type='table'")
        .get()
      check((stamped ? db.prepare('SELECT space FROM space_identity').get()?.space : undefined) === space)
      check(db.prepare('PRAGMA user_version').get().user_version === 2)
      check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok')
      check(!db.prepare('PRAGMA foreign_key_check').get())
      const table = name === 'memory.sqlite' ? 'memory' : 'chat'
      check(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
    } finally {
      db.close()
    }
    const hash = createHash('sha256'),
      buf = Buffer.alloc(65536)
    const fd = openSync(file, 'r')
    try {
      let n
      while ((n = readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n))
      hashes[name] = hash.digest('hex')
    } finally {
      closeSync(fd)
    }
  }
  return hashes
}
// Both databases use rollback journals. Hold BEGIN IMMEDIATE across the pair
// during backup. Restore only into a newly-created directory, never a live DB.
export function transfer(from, to, db = null, space, owned) {
  const expected = db ? null : JSON.parse(readFileSync(join(from, 'snapshot.json'), 'utf8'))
  if (!db && space) {
    check(expected.space === space && readFileSync(join(to, '.space'), 'utf8') === space)
  } else mkdirSync(to, { mode: 0o700 })
  try {
    function copy() {
      for (const name of names) {
        check(lstatSync(join(from, name)).isFile())
        const target = join(to, name)
        copyFileSync(join(from, name), target, constants.COPYFILE_EXCL)
        chmodSync(target, 0o600)
      }
    }
    if (db) db.snapshot(copy)
    else copy()
    const hashes = inspect(to, space)
    if (db)
      writeFileSync(join(to, 'snapshot.json'), JSON.stringify({ version: 1, hashes, space, owned }), {
        mode: 0o600,
        flag: 'wx',
      })
    else check(expected.version === 1 && names.every((n) => expected.hashes[n] === hashes[n]))
  } catch (e) {
    if (db || !space) rmSync(to, { recursive: true, force: true })
    throw e
  }
}
export function encode(entries, format) {
  if (format === 'json') return JSON.stringify(entries, null, 2) + '\n'
  check(format === 'md')
  return entries
    .map(
      (r) =>
        '## ' +
        r.title +
        '\n<!-- categories: ' +
        r.categories.join(',') +
        ' -->\n\n' +
        r.body.replace(/^/gm, '    ') +
        '\n',
    )
    .join('\n')
}
export function decode(text, format) {
  if (format === 'json') return JSON.parse(text)
  check(format === 'md')
  const lines = text.replace(/\r\n/g, '\n').split('\n'),
    entries = []
  let current
  for (const line of lines) {
    if (line.startsWith('## ')) {
      current = { title: line.slice(3), body: '' }
      entries.push(current)
    } else if (line.trim() || current) {
      check(current)
      const tags = !current.body && line.match(/^<!-- categories: ([a-z,]+) -->$/)
      if (tags) current.categories = tags[1].split(',')
      else current.body += line.replace(/^    /, '') + '\n'
    }
  }
  return entries.map((r) => ({ ...r, body: r.body.trim() }))
}
