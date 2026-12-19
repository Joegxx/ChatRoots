import { dirname, parse } from 'node:path'
import { digest } from '../plugin-sdk/ids.mjs'
import { control, spaces } from './control.mjs'

const check = (ok) => {
  if (!ok) throw Error('Assignment conflict')
}
const sessionKey = (key) => 's-' + digest(key)
const group = (project) => project || 'global'
function ruleFor(rules, project, parents = []) {
  return rules[group(project)] || parents.map((id) => rules['tree-' + id]).find(Boolean) || rules.default
}
function parentsOf(path, home) {
  if (!path || !home) return []
  const ids = []
  for (let dir = dirname(path); dir !== home && dir !== parse(dir).root; dir = dirname(dir))
    ids.push('p-' + digest(dir).slice(0, 24))
  return ids
}
const projectKey = (id, project) => 'instance-' + id + '-' + project
const resourceKey = (adapter, project) => 'resources-' + adapter + '-' + project
export const usesSpace = (rules, space) => Object.values(rules).includes(space)

// Membership in a project never grants access to its sessions. Only a source rule
// or an explicit record decision can do that. Existing decisions are immutable.
export function decide(dir, preview, changes) {
  return control(
    dir,
    ({ state, save }) => {
      const choices = new Set(['default', 'global'])
      for (const row of preview.groups) {
        choices.add(row.id)
        if (row.id.startsWith('p-') && row.path.startsWith('~/')) choices.add('tree-' + row.id)
        for (const s of row.sessions) choices.add(s.id)
      }
      state.rules ??= {}
      const rules = (state.rules[preview.id] ??= {})
      for (const [key, value] of Object.entries(changes)) {
        check(choices.has(key) && spaces.includes(value))
        check(!rules[key] || rules[key] === value)
        if (key.startsWith('s-')) {
          const item = preview.groups.flatMap((r) => r.sessions).find((s) => s.id === key)
          check(!item.locked || item.locked === value)
        }
        rules[key] = value
      }
      check(Object.keys(rules).length)
      for (const [key, value] of Object.entries(rules))
        if (key.startsWith('tree-')) check(rules[key.slice(5)] === value)
      state.roots ??= {}
      check(!state.roots[preview.id] || state.roots[preview.id] === preview.identity)
      state.roots[preview.id] = preview.identity
      save(preview.version)
    },
    true,
  )
}
export function summary(dir, instance, batch, version) {
  return control(dir, ({ owner, state, version: current }) => {
    check(version === current && !Object.keys(batch.issues).length)
    const groups = new Map(
      batch.projects.map((p) => [
        p.id,
        { ...p, sessions: [], memories: 0, notes: batch.references.get(p.id) || 0 },
      ]),
    )
    for (const row of groups.values()) row.parents = parentsOf(batch.roots.get(row.id), batch.home)
    groups.set('global', { id: 'global', sessions: [], memories: 0, notes: 0 })
    for (const s of batch.sessions) {
      const id = sessionKey(s.key)
      groups.get(s.project).sessions.push({ id, time: s.time, locked: owner(id) })
    }
    for (const m of batch.memories) groups.get(group(m.project)).memories++
    return {
      id: instance.id,
      version,
      identity: instance.identity,
      rules: state.rules?.[instance.id] || {},
      groups: [...groups.values()],
    }
  })
}
export function partition(batch, space, rules, registry, adapter) {
  const ids = new Map(),
    projects = new Set(),
    claims = new Set()
  const scope = (project) => ruleFor(rules, project, parentsOf(batch.roots.get(project), batch.home))
  const sessions = batch.sessions.filter((row) => {
    const key = sessionKey(row.key)
    const previous = registry.owner(key)
    const chosen = rules[key] || scope(row.project)
    if (previous && chosen && previous !== chosen && !registry.owner('at-' + digest(key + row.project)))
      throw Error('A session changed scope')
    const target = previous || chosen
    ids.set(row.key, target)
    if (target !== space) return false
    projects.add(row.project)
    claims.add('at-' + digest(key + row.project))
    claims.add(key)
    return true
  })
  const memories = batch.memories.filter((row) => {
    const key = 'm-' + digest(JSON.stringify([batch.id, row.native]))
    const previous = registry.owner(key)
    const evidence = new Set(row.evidence.map((e) => ids.get(e.sid) || registry.owner(sessionKey(e.sid))))
    const byGroup = scope(row.project)
    const linked = evidence.size === 1 && [...evidence][0]
    // Unresolved, contradictory or cross-space references cannot authorize a new import.
    const target = previous || (row.evidence.length ? linked : byGroup)
    if (target !== space) return false
    if (
      row.evidence.length &&
      (!linked || linked !== space || (byGroup && byGroup !== space && row.project === null))
    ) {
      if (previous) throw Error('Inconsistent evidence')
      return false
    }
    if (row.native.startsWith('file:')) {
      const file = 'f-' + digest(row.native)
      const other = registry.owner(file)
      if (other && other !== space) return false
      claims.add(file)
    }
    if (row.project) projects.add(row.project)
    claims.add(key)
    return true
  })
  // Do not surface a conflict fingerprint derived from variants in a different space.
  for (const m of memories)
    if (m.conflict) {
      const local = memories.filter((v) => v.conflict === m.conflict)
      if (local.length !== batch.memories.filter((v) => v.conflict === m.conflict).length)
        throw Error('Split conflict group')
    }
  for (const project of projects) {
    const key = resourceKey(adapter, project)
    if (scope(project) === space) {
      if (!registry.owner(key)) claims.add(key)
      claims.add(projectKey(batch.id, project))
    }
  }
  for (const key of claims) registry.claim(key, space)
  return {
    ...batch,
    sessions,
    memories,
    projects: batch.projects.filter((p) => projects.has(p.id)),
    requireDeletion: adapter === 'workbuddy',
  }
}
export function inventoryScope(dir, instance, project, space) {
  return control(dir, ({ state, owner }) => {
    const rules = state.rules?.[instance.id]
    if (!rules || !usesSpace(rules, space) || state.roots[instance.id] !== instance.identity) return null
    const global = ruleFor(rules, null) === space
    const local =
      !!project &&
      owner(projectKey(instance.id, project)) === space &&
      owner(resourceKey(instance.adapter, project)) === space
    return global || local ? { global, local } : null
  })
}
