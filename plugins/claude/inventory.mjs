import { join } from 'node:path'
export function discoverClaude({ home, paths, root, json, servers, skills, disable }) {
  const dir = paths.claude,
    file = dir === join(home, '.claude') ? join(home, '.claude.json') : join(dir, '.claude.json')
  const config = json(file)
  const settings = join(dir, 'settings.json'),
    prefs = json(settings)
  const project = root ? config.projects?.[root] || {} : {}
  const local = root ? [join(root, '.claude/settings.json'), join(root, '.claude/settings.local.json')] : []
  const layers = [prefs, ...local.map(json)]
  const flags = Object.assign(Object.create(null), ...layers.map((s) => s.enabledPlugins))
  const plugins = json(join(dir, 'plugins/installed_plugins.json')).plugins
  for (const [id, entries] of Object.entries(plugins || {})) {
    if (!Array.isArray(entries)) continue
    for (const { scope, installPath, projectPath } of entries) {
      if (
        !installPath?.startsWith(join(dir, 'plugins') + '/') ||
        (scope !== 'user' && (!root || projectPath !== root))
      )
        continue
      const name = id.split('@')[0]
      const status = flags[id] === false ? 'disabled' : flags[id] === true ? 'installed' : 'check'
      skills(join(installPath, 'skills'), { prefix: name + ':', project: scope !== 'user', status })
      const path = join(installPath, '.mcp.json'),
        data = json(path)
      servers(data.mcpServers || data, path, {
        disabled: status === 'disabled',
        check: status === 'check',
        project: scope !== 'user',
      })
    }
  }
  servers(prefs.mcpServers, settings, { check: true })
  servers(config.mcpServers, file)
  skills(join(dir, 'skills'))
  if (root) {
    const p = join(root, '.mcp.json')
    const approved = layers.some((s) => s.enableAllProjectMcpServers === true)
    for (const [k, v] of Object.entries(json(p).mcpServers || {})) {
      const enabled =
        approved ||
        [...layers, project].some(
          (s) => Array.isArray(s.enabledMcpjsonServers) && s.enabledMcpjsonServers.includes(k),
        )
      servers({ [k]: v }, p, { check: !enabled })
    }
    for (const path of local) servers(json(path).mcpServers, path, { check: true })
    servers(project.mcpServers, file, { project: true })
    skills(join(root, '.claude/skills'))
  }
  for (const s of [config, ...layers, project]) {
    disable('mcp', s.disabledMcpServers)
    if (root) disable('mcp', s.disabledMcpjsonServers)
  }
}
