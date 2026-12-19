import { join } from 'node:path'
export function discoverOpencode({ home, paths, root, json, servers, skills }) {
  const files = [paths.openconfig, ...(root ? [root, join(root, '.opencode')] : [])].flatMap((d) =>
    ['opencode.json', 'opencode.jsonc'].map((f) => join(d, f)),
  )
  const denied = new Map()
  for (const path of files) {
    const cfg = json(path)
    servers(cfg.mcp, path)
    const rule = cfg.permission?.skill
    if (typeof rule === 'string') denied.set('*', rule)
    else for (const [k, v] of Object.entries(rule || {})) denied.set(k, v)
  }
  const flags = { disabled: (name) => (denied.get(name) || denied.get('*')) === 'deny' }
  for (const base of [home, ...(root ? [root] : [])]) {
    skills(join(base, '.agents/skills'), flags)
    skills(join(base, '.claude/skills'), flags)
    const folder = base === home ? paths.openconfig : join(base, '.opencode')
    skills(join(folder, 'skill'), flags)
    skills(join(folder, 'skills'), flags)
  }
}
