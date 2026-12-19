import { join } from 'node:path'
export function discoverKiro({ paths, root, json, servers, skills }) {
  for (const dir of [paths.kiro, ...(root ? [join(root, '.kiro')] : [])]) {
    const file = join(dir, 'settings/mcp.json')
    const profile = join(dir, 'agents/kiro_default.json')
    const agent = json(profile)
    servers(json(file).mcpServers, file, { disabled: agent.includeMcpJson === false })
    servers(agent.mcpServers, profile)
    skills(join(dir, 'skills'))
  }
}
