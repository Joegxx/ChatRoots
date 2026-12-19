import { homedir } from 'node:os'
import { join } from 'node:path'
import { adapters, locations, collect } from '../packages/ingest/scan.mjs'
import { canonical, stat } from '../packages/ingest/read.mjs'
import { workBuddyProfile } from '../plugins/workbuddy/index.mjs'
import { digest } from '../packages/plugin-sdk/ids.mjs'
import { control } from '../packages/spaces/control.mjs'
import { summary, inventoryScope } from '../packages/spaces/routing.mjs'
import { loadExtension, extendInventory } from './extension.mjs'
import { inventory } from '../packages/ingest/inventory.mjs'

export async function instances(opts) {
  const home = opts.home || homedir(),
    paths = opts.paths || locations(home)
  const extension = await loadExtension(opts)
  const plugins = [...adapters, ...(extension ? [extension] : [])]
  const defaults = plugins.map((p) => ({
    id: p.id,
    label: p.label,
    adapter: p.id,
    root: paths[p.id],
    custom: p !== extension,
  }))
  const { state, version } = control(opts.dir, ({ state, version }) => ({ state, version }))
  const list = [...defaults, ...(state.instances || [])].map((row) => {
    const plugin = plugins.find((p) => p.id === row.adapter)
    if (!plugin) throw Error('Unknown adapter')
    const mapped = { ...paths }
    if (row.root) mapped[row.adapter] = row.root
    if (row.adapter === 'opencode' && row.id !== row.adapter) mapped.openconfig = join(row.root, 'config')
    let ready = !row.root || !!stat(row.root)?.isDirectory()
    let account = null
    if (ready && row.adapter === 'workbuddy') {
      try {
        account = workBuddyProfile(row.root)
        if (account === undefined) ready = false
      } catch {
        ready = false
      }
    }
    const identity = digest(
      JSON.stringify([
        row.adapter,
        canonical(row.root || home),
        row.adapter === 'opencode' ? mapped.openconfig : null,
        account,
      ]),
    )
    const changed = !!state.roots?.[row.id] && state.roots[row.id] !== identity
    return {
      ...row,
      ready,
      changed,
      plugin,
      paths: mapped,
      identity,
      rules: state.rules?.[row.id] || {},
      extension: plugin === extension,
    }
  })
  return { defaults, list, version, home }
}
export async function probe(opts, id) {
  const { list, version, home } = await instances(opts)
  const item = list.find((x) => x.id === id)
  if (!item?.ready || item.changed) throw Error('Unavailable source')
  const batch = await collect(item.plugin, home, item.paths, new Map(), item)
  if (Object.keys(batch.issues).length) throw Error('Incomplete source')
  return summary(opts.dir, item, batch, version)
}
export async function spaceInventory(opts, space, project, root) {
  const { list, home } = await instances(opts)
  const data = { items: [], issues: [] }
  for (const item of list) {
    const scope = inventoryScope(opts.dir, item, project, space)
    if (!scope || !item.ready || item.changed) continue
    const context = { home, paths: item.paths, root: scope.local ? root : null }
    if (item.extension) {
      if (scope.global) await extendInventory(data, opts, context)
      continue
    }
    const part = inventory({ ...context, only: item.adapter, isolated: true, includeGlobal: scope.global })
    for (const key of ['items', 'issues'])
      for (const row of part[key]) {
        if (key === 'items' && (row.scope === 'project' ? !scope.local : !scope.global)) continue
        data[key].push({ ...row, agent: item.id })
      }
  }
  return data
}
