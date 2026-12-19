import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { homedir } from 'node:os'
import { instances } from './instances.mjs'
import {
  addInstance,
  controlled,
  guardRoot,
  initialize,
  legacy,
  migrationPreview,
  projectInfo,
  spaces,
} from '../packages/spaces/control.mjs'
import { decide } from '../packages/spaces/routing.mjs'

function preview(options, id) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./probe.mjs', import.meta.url), { workerData: { options, id } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => reject(Error('Preview ended')))
  })
}
export function spaceManager(opts, runtime, busy) {
  const { dir, demo } = opts
  guardRoot(dir)
  if (!demo && !legacy(dir) && !controlled(dir)) initialize(dir)
  const previews = new Map()
  let probing = false
  return async function manage({ action, space, id, changes, nonce, root, targets, ...input }) {
    const on = controlled(dir)
    if (action === 'menu') return { spaces: on ? spaces : [], demo: !!demo }
    if (demo) throw Error()
    if (action === 'preflight') return migrationPreview(dir)
    if (action === 'activate' && !on && !busy() && input.confirm === true) {
      initialize(dir)
      return { ok: true }
    }
    if (!on) throw Error()
    if (action === 'open' && spaces.includes(space)) return { token: runtime(space).key }
    if (action === 'pin') {
      if (!Array.isArray(targets) || !targets.length || !targets.every((s) => spaces.includes(s)))
        throw Error()
      const p = projectInfo(opts.home || homedir(), root)
      for (const target of new Set(targets)) runtime(target).db.pinProject(p)
      return { id: p.id }
    }
    if (action === 'assign') {
      if (busy()) throw Error()
      const plan = previews.get(nonce)
      if (!plan || plan.id !== id) throw Error()
      decide(dir, plan, changes)
      previews.clear()
      return { ok: true }
    }
    const { defaults, list, version, home } = await instances(opts)
    if (action === 'list')
      return {
        version,
        list: list.map(({ id, label, root, adapter, custom, rules, ready, changed }) => ({
          id,
          label,
          adapter,
          custom,
          ready,
          changed,
          root: root?.startsWith(home + '/') ? '~' + root.slice(home.length) : root,
          assigned: [...new Set(Object.values(rules))],
        })),
      }
    if (action === 'add') return { id: addInstance(opts, defaults, { ...input, root }) }
    if (action === 'preview' && !probing) {
      probing = true
      try {
        const plan = await preview(opts, id)
        const nonce = randomUUID()
        if (previews.size >= 4) previews.delete(previews.keys().next().value)
        previews.set(nonce, plan)
        const { identity, ...safe } = plan
        return { ...safe, nonce }
      } finally {
        probing = false
      }
    }
    throw Error()
  }
}
