import { cliProvider } from './cli.mjs'
import { openai } from './openai.mjs'

export function plugins(additional = []) {
  const registry = new Map()
  for (const plugin of [cliProvider('codex'), cliProvider('claude'), openai, ...additional]) {
    if (
      !/^[a-z][a-z0-9-]{1,48}$/.test(plugin.id) ||
      !plugin.label?.trim() ||
      registry.has(plugin.id) ||
      typeof plugin.complete !== 'function'
    )
      throw Error('Invalid curator plugin')
    registry.set(plugin.id, plugin)
  }
  return registry
}
