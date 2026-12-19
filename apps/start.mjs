import { controlled, control, guardRoot, spaceDir } from '../packages/spaces/control.mjs'
import { usesSpace, partition } from '../packages/spaces/routing.mjs'
import { instances } from './instances.mjs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { store } from '../packages/store/service.mjs'
import { collect, locations, sources } from '../packages/ingest/scan.mjs'
import { loadExtension } from './extension.mjs'
import { sample } from '../plugins/sample/index.mjs'
import { dashboardFixtures, projects } from '../plugins/sample/data.mjs'

export function config(demo = false) {
  const dir = demo
    ? fileURLToPath(new URL('../.chatroots-demo/', import.meta.url))
    : process.env.CHATROOTS_DATA_DIR || fileURLToPath(new URL('../.chatroots/', import.meta.url))
  return { dir: resolve(dir), demo }
}
export async function sync(opts, progress = () => {}) {
  const { dir, home = homedir(), demo = false, force = false } = opts
  guardRoot(dir)
  if (controlled(dir) || opts.space) return syncSpace(opts, progress)
  const extension = await loadExtension(opts)
  const plugins = demo
    ? (opts.data || dashboardFixtures()).map(sample)
    : [...(opts.plugins || sources), ...(extension ? [extension] : [])]
  const db = store(dir)
  const ids = new Set()
  try {
    for (const plugin of plugins) {
      const { id, label } = plugin
      if (!/^[a-z][a-z0-9-]{1,48}$/.test(id) || ids.has(id) || id === 'manual')
        throw Error('Invalid collector registration')
      ids.add(id)
      progress({ id })
      const start = Date.now()
      try {
        const batch = await collect(
          plugin,
          home,
          opts.paths || locations(home),
          force ? new Map() : db.cache(id),
        )
        if (demo) batch.projects = projects.map((p) => ({ id: p.id, label: p.name, path: '' }))
        const ok = db.publish(batch)
        progress({
          id,
          ok,
          reused: batch.sessions.filter((s) => s.cached).length,
          issues: batch.issues,
          ms: Date.now() - start,
        })
      } catch (err) {
        const issues = { 'snapshot-failed': 1 }
        db.failure(id, label, issues)
        progress({ id, ok: false, issues, code: err.code || err.name })
        if (opts.failFast) throw err
      }
    }
    return db.catalog()
  } finally {
    db.close()
  }
}

async function syncSpace(opts, progress) {
  const { dir, space } = opts
  const target = spaceDir(dir, space)
  const { list, version, home } = await instances(opts)
  const db = store(target)
  try {
    for (const item of list) {
      const { id, label, rules } = item
      if (!usesSpace(rules, space)) continue
      const start = Date.now()
      const generation = control(dir, (reg) => reg.startScan(id), true)
      progress({ id })
      try {
        if (item.changed || !item.ready) throw Error('Unavailable instance')
        // The compatibility collectors enumerate a complete snapshot in worker memory.
        // Never write an unpartitioned batch, including on rescan or failure.
        const batch = await collect(
          item.plugin,
          home,
          item.paths,
          opts.force ? new Map() : db.cache(id),
          item,
        )
        // Reserve ownership before publication. If the process stops between
        // transactions a retry may only publish the same records to the same store.
        const scoped = control(
          dir,
          (reg) => {
            if (reg.currentScan(id) !== generation || reg.version !== version) throw Error('Stale scan')
            if (!Object.keys(batch.issues).length) return partition(batch, space, rules, reg, item.adapter)
          },
          true,
        )
        const ok = control(
          dir,
          (reg) => {
            if (reg.currentScan(id) !== generation || reg.version !== version) throw Error('Stale scan')
            if (scoped) return db.publish(scoped)
            db.failure(id, label, batch.issues)
            return false
          },
          true,
        )
        progress({ id, ok, issues: batch.issues, ms: Date.now() - start })
      } catch (e) {
        const issues = { 'snapshot-failed': 1 }
        control(
          dir,
          (reg) => {
            if (reg.currentScan(id) === generation) db.failure(id, label, issues)
          },
          true,
        )
        progress({ id, ok: false, issues })
        if (opts.failFast) throw e
      }
    }
    return db.catalog()
  } finally {
    db.close()
  }
}
