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
