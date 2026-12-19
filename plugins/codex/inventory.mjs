import { join, dirname } from 'node:path'

// Project only the sections used by discovery. Never expose a full TOML tree to the browser.
function config(text, bad) {
  const mcp = Object.create(null),
    plugins = Object.create(null),
    skills = []
  let section = null,
    block = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (block) {
      if (line.includes(block)) block = ''
      continue
    }
    const multi = line.match(/=\s*("""|''')/)
    if (multi) {
      if (!line.split(multi[1]).slice(2).length) block = multi[1]
      continue
    }
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      section = null
      if (/^\[\[\s*skills\.config\s*\]\]/.test(line)) {
        section = {}
        skills.push(section)
        continue
      }
      const m = line.match(
        /^\[\s*(mcp_servers|plugins)\s*\.\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*\]\s*(?:#.*)?$/,
      )
      if (m) section = (m[1] === 'plugins' ? plugins : mcp)[m[2] || m[3] || m[4]] = {}
      else if (/^\[\s*mcp_servers\s*\]/.test(line)) bad()
      continue
    }
    const m = line.match(
      /^(enabled|command|url|path)\s*=\s*(true|false|"(?:\\.|[^"\\])*"|'[^']*')\s*(?:#.*)?$/,
    )
    if (section && m) {
      try {
        section[m[1]] = m[2][0] === "'" ? m[2].slice(1, -1) : JSON.parse(m[2])
      } catch {
        bad()
      }
    } else if (section && /^(enabled|command|url|path)\s*=/.test(line)) bad()
  }
  return { mcp, plugins, skills }
}
export function discoverCodex({ home, paths, root, read, json, folders, servers, skills, issue }) {
  const dir = paths.codex
  const path = join(dir, 'config.toml')
  const global = config(read(path), () => issue(path, 'format'))
  const localPath = root && join(root, '.codex/config.toml')
  const local = config(localPath ? read(localPath) : '', () => issue(localPath, 'format'))
  const disabled = new Map(
    [...global.skills, ...local.skills]
      .filter((v) => typeof v.path === 'string')
      .map((v) => [v.path.replace(/^~\//, home + '/'), v.enabled === false]),
  )
  const policy = { disabled: (_, file) => disabled.get(file) || disabled.get(dirname(file)) }
  for (const [plugin, flags] of Object.entries(global.plugins)) {
    if (!/^[\w-]+@[\w-]+$/.test(plugin)) continue
    const [name, market] = plugin.split('@')
    const base = join(dir, 'plugins/cache', market, name)
    const version = folders(base)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .at(-1)
    if (!version) continue
    const folder = join(base, version)
    const file = join(folder, '.mcp.json')
    const manifest = json(join(folder, '.codex-plugin/plugin.json'))
    const data = json(file)
    servers(data.mcpServers || data, file, { disabled: flags.enabled === false })
    if (typeof manifest.mcpServers === 'object')
      servers(manifest.mcpServers, join(folder, '.codex-plugin/plugin.json'), {
        disabled: flags.enabled === false,
      })
    skills(join(folder, 'skills'), {
      ...policy,
      prefix: name + ':',
      status: flags.enabled === false ? 'disabled' : 'installed',
    })
  }
  servers(global.mcp, path)
  skills(join(dir, 'skills/.system'), policy)
  skills(join(home, '.agents/skills'), policy)
  skills(join(dir, 'skills'), policy)
  if (root) {
    servers(local.mcp, localPath)
    skills(join(root, '.codex/skills'), policy)
    skills(join(root, '.agents/skills'), policy)
  }
}
