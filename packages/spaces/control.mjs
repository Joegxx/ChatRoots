import { DatabaseSync } from 'node:sqlite'
import { existsSync, writeFileSync, readFileSync, mkdirSync, realpathSync, lstatSync } from 'node:fs'
import { join, relative, isAbsolute, basename, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { digest } from '../plugin-sdk/ids.mjs'
import { canonical, stat } from '../ingest/read.mjs'

export const spaces = ['work', 'personal']
const valid = (ok) => {
  if (!ok) throw Error('Invalid space or stale routing rules')
}
export const controlled = (dir) => existsSync(join(dir, 'control.sqlite'))
export const legacy = (dir) => existsSync(join(dir, 'memory.sqlite'))
export function guardRoot(dir) {
  const real = canonical(dir) || resolve(dir)
  valid(
    !existsSync(join(real, 'snapshot.json')) &&
      !existsSync(join(real, '.space')) &&
      !(basename(resolve(real, '..')) === 'spaces' && controlled(resolve(real, '../..'))),
  )
}
export function spaceDir(dir, space) {
  guardRoot(dir)
  valid(controlled(dir) && spaces.includes(space))
  const path = join(dir, 'spaces', space)
  valid(lstatSync(join(dir, 'spaces')).isDirectory() && lstatSync(path).isDirectory())
  valid(stat(join(path, '.space'))?.isFile() && readFileSync(join(path, '.space'), 'utf8') === space)
  for (const f of ['memory.sqlite', 'sessions.sqlite'])
    if (existsSync(join(path, f))) valid(lstatSync(join(path, f)).isFile())
  return path
}
export function resolveStore(dir, space) {
  guardRoot(dir)
  if (!controlled(dir)) {
    valid(!space)
    return dir
  }
  if (!space) throw Error('Space required. Use --space work or --space personal.')
  return spaceDir(dir, space)
}
export function initialize(dir) {
  guardRoot(dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (controlled(dir)) return
  const parent = join(dir, 'spaces')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  valid(lstatSync(parent).isDirectory())
  for (const space of spaces) {
    const path = join(parent, space)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    valid(lstatSync(path).isDirectory() && !legacy(path) && !existsSync(join(path, 'sessions.sqlite')))
    writeFileSync(join(path, '.space'), space, { mode: 0o600, flag: 'wx' })
  }
  const db = new DatabaseSync(join(dir, 'control.sqlite'))
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,config TEXT NOT NULL) STRICT;
      INSERT INTO settings VALUES(1,1,'{}');
      CREATE TABLE scan(instance TEXT PRIMARY KEY, generation INTEGER NOT NULL) STRICT;
      CREATE TABLE owner(item TEXT PRIMARY KEY, space TEXT NOT NULL CHECK(space IN ('work','personal'))) STRICT;
      COMMIT;`)
  } finally {
    db.close()
  }
}
export function control(dir, fn, write = false) {
  valid(stat(join(dir, 'control.sqlite'))?.isFile())
  const db = new DatabaseSync(join(dir, 'control.sqlite'), { readOnly: !write })
  try {
    db.exec('PRAGMA busy_timeout=4000; PRAGMA trusted_schema=OFF; ' + (write ? 'BEGIN IMMEDIATE' : 'BEGIN'))
    const { version, config } = db.prepare('SELECT * FROM settings WHERE id=1').get()
    const state = JSON.parse(config)
    const owner = db.prepare('SELECT space FROM owner WHERE item=?')
    const claim = write && db.prepare('INSERT OR IGNORE INTO owner VALUES(?,?)')
    const result = fn({
      state,
      version,
      startScan: (id) =>
        db
          .prepare(
            'INSERT INTO scan VALUES(?,1) ON CONFLICT(instance) DO UPDATE SET generation=generation+1 RETURNING generation',
          )
          .get(id).generation,
      currentScan: (id) => db.prepare('SELECT generation FROM scan WHERE instance=?').get(id)?.generation,
      owned: (space) =>
        db
          .prepare('SELECT item FROM owner WHERE space=? ORDER BY item')
          .all(space)
          .map((row) => row.item),
      owner: (key) => owner.get(key)?.space,
      claim: (key, space) => {
        claim.run(key, space)
        valid(owner.get(key)?.space === space)
      },
      save: (expected) => {
        valid(expected === version)
        db.prepare('UPDATE settings SET version=version+1,config=? WHERE id=1').run(JSON.stringify(state))
      },
    })
    db.exec('COMMIT')
    return result
  } finally {
    db.close()
  }
}
export function localFolder(home = homedir(), input) {
  valid(typeof input === 'string' && input.length <= 4096)
  const path = canonical(input.startsWith('~/') ? join(home, input.slice(2)) : input)
  valid(path && stat(path)?.isDirectory())
  const rel = relative(realpathSync(home), path)
  valid(rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
  return path
}
export function projectInfo(home = homedir(), input) {
  const path = localFolder(home, input)
  return {
    id: 'p-' + digest(path).slice(0, 24),
    label: basename(path),
    path: '~/' + relative(realpathSync(home), path),
  }
}
export function addInstance(opts, defaults, { adapter, root, label, version }) {
  valid(
    defaults.some((d) => d.id === adapter && d.custom) &&
      typeof label === 'string' &&
      label.trim() &&
      label.length <= 48,
  )
  const path = localFolder(opts.home, root)
  return control(
    opts.dir,
    ({ state, save }) => {
      state.instances ??= []
      valid(
        ![...defaults, ...state.instances].some((d) => {
          if (!d.root) return false
          const other = canonical(d.root) || d.root
          return path === other || path.startsWith(other + sep) || other.startsWith(path + sep)
        }),
      )
      const id = 'src-' + randomUUID()
      state.instances.push({ id, adapter, root: path, label: label.trim() })
      save(version)
      return id
    },
    true,
  )
}
// An old index remains separate and unopened for writes in multi-space mode.
export function migrationPreview(dir) {
  if (!legacy(dir)) return null
  const read = (name, fn) => {
    const db = new DatabaseSync(join(dir, name + '.sqlite'), { readOnly: true })
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
      return fn((q) => db.prepare(q))
    } finally {
      db.close()
    }
  }
  const counts = read('sessions', (q) =>
    q('SELECT project,count(*) AS chats FROM chat GROUP BY project').all(),
  )
  return read('memory', (q) => {
    const has = (name) => !!q("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(name)
    const count = (sql) => q('SELECT count(*) AS n FROM ' + sql).get().n
    return {
      sessions: counts.reduce((n, r) => n + r.chats, 0),
      candidates: count(
        "revision r JOIN memory m ON r.memory_id=m.id WHERE r.state='candidate' AND m.active=1 AND m.kind IN ('native','manual')",
      ),
      pending: has('assessment')
        ? count(
            "assessment a JOIN revision r ON a.revision_id=r.id JOIN memory m ON r.memory_id=m.id WHERE r.state='candidate' AND m.active=1",
          )
        : 0,
      archives: has('assessment_history') ? count('assessment_history') : 0,
      evidence: count('evidence'),
      conflicts: has('source_variant')
        ? q('SELECT count(DISTINCT fingerprint) n FROM source_variant').get().n
        : 0,
      projects:
        q(`SELECT id,label,path,(SELECT count(*) FROM memory m WHERE m.project=p.id AND active=1) records
        FROM project p ORDER BY label`)
          .all()
          .map((p) => ({ ...p, chats: counts.find((c) => c.project === p.id)?.chats || 0 })),
      global: count('memory WHERE project IS NULL AND active=1'),
    }
  })
}
