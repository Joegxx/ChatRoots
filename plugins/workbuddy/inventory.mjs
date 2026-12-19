import { join } from 'node:path'
export function discoverWorkBuddy({ paths, root, json, servers, skills }) {
  for (const dir of [paths.workbuddy, ...(root ? [join(root, '.workbuddy')] : [])]) {
    const file = join(dir, '.mcp.json')
    servers(json(file).mcpServers, file)
    skills(join(dir, 'skills'))
  }
}
