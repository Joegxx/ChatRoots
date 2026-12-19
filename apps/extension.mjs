import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { adapters } from '../packages/ingest/scan.mjs'
import { redact } from '../packages/ingest/read.mjs'

// Only the embedding application can opt in. No discovery via HTTP, project files or database fields.
export async function loadExtension(options) {
  if (options.demo || !options.extension) return null
  if (!isAbsolute(options.extension)) throw Error('Expected an absolute local extension path')
  const { default: plugin } = await import(pathToFileURL(options.extension).href)
  if (
    !plugin ||
    !/^[a-z][a-z0-9-]{1,48}$/.test(plugin.id) ||
    plugin.id === 'manual' ||
    adapters.some((s) => s.id === plugin.id) ||
    typeof plugin.label !== 'string' ||
    !plugin.label.trim() ||
    typeof plugin.collect !== 'function'
  )
    throw Error('Invalid extension')
  return plugin
}

const tidy = (s, limit = 160) =>
  redact(s)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, limit)
export async function extendInventory(result, options, context) {
  const plugin = await loadExtension(options)
  if (!plugin?.inventory) return result
  const agent = plugin.id
  const issue = (source) =>
    result.issues.push({ agent, source: tidy(source) || plugin.label, reason: 'extension' })
  try {
    const data = await plugin.inventory(context)
    const rows = []
    for (const item of data.items) {
      if (!['mcp', 'skill'].includes(item.type) || !tidy(item.name)) continue
      const row = {
        agent,
        type: item.type,
        name: tidy(item.name),
        source: tidy(item.source, 260),
        scope: item.scope === 'project' && context.root ? 'project' : 'global',
        status: ['configured', 'installed', 'disabled', 'check'].includes(item.status)
          ? item.status
          : 'check',
      }
      if (row.type === 'mcp')
        row.protocol = ['HTTP', 'SSE', 'stdio', 'remote'].includes(item.protocol) ? item.protocol : '—'
      else row.description = tidy(item.description, 260)
      rows.push(row)
    }
    for (const warning of data.issues || []) issue(warning)
    result.items.push(...rows)
    result.items.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
  } catch {
    issue(plugin.label)
  }
  return result
}
