import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { inventory } from '../packages/ingest/inventory.mjs'
import { locations } from '../packages/ingest/scan.mjs'
import { createApp } from '../apps/server.mjs'
import { sync } from '../apps/start.mjs'

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'chatroots-resources-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = locations(home, {}),
    root = join(home, 'project')
  mkdirSync(root)
  function put(name, body) {
    const path = join(home, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body))
  }
  const load = (project = false) => inventory({ paths, home, root: project ? root : null })
  return { home, paths, root, put, load }
}
const pick = (data, agent, name) => data.items.find((x) => x.agent === agent && x.name === name)

test('all adapters project safe metadata and hide credentials, commands and nested tables', (t) => {
  const { put, load } = setup(t)
  put(
    '.codex/config.toml',
    '[mcp_servers."acme.tools"]\nurl="https://SECRET"\nenabled = false # offline\n[mcp_servers."acme.tools".env]\nSECRET="SECRET"\n[mcp_servers.local]\ncommand="SECRET"',
  )
  put('.claude.json', {
    mcpServers: { docs: { type: 'sse', url: 'SECRET', headers: { Authorization: 'SECRET' } } },
    disabledMcpServers: ['docs'],
  })
  put(
    '.config/opencode/opencode.jsonc',
    '{ // comment\n "mcp":{"docs":{"url":"https://SECRET/","type":"remote",},},}',
  )
  put('.kiro/settings/mcp.json', {
    mcpServers: { cli: { command: 'SECRET', args: ['SECRET'], disabled: true } },
  })
  const data = load()
  assert.equal(data.issues.length, 0)
  assert.equal(data.items.length, 5)
  assert.equal(pick(data, 'codex', 'acme.tools').status, 'disabled')
  assert.equal(pick(data, 'codex', 'local').protocol, 'stdio')
  assert.equal(pick(data, 'claude', 'docs').status, 'disabled')
  assert.equal(pick(data, 'opencode', 'docs').protocol, 'HTTP')
  assert.equal(pick(data, 'kiro', 'cli').status, 'disabled')
  assert.doesNotMatch(JSON.stringify(data), /SECRET|headers|Authorization|command|args/)
})
test('project overrides stay local and shared symlinked skills are deduplicated', (t) => {
  const { home, put, load } = setup(t)
  put('.agents/skills/util/SKILL.md', '---\nname: helper\ndescription: public\n---\nSECRET')
  mkdirSync(join(home, '.codex/skills'), { recursive: true })
  symlinkSync(join(home, '.agents/skills/util'), join(home, '.codex/skills/linked'))
  put('.config/opencode/opencode.json', { mcp: { remote: { url: 'https://SECRET' } } })
  put('project/opencode.json', { mcp: { remote: { enabled: false } } })
  put(
    'project/.agents/skills/custom/SKILL.md',
    '---\nname: helper\ndescription: project version\n---\nSECRET',
  )
  put('project/.mcp.json', {
    mcpServers: { approved: { command: 'SECRET' }, pending: { command: 'SECRET' } },
  })
  put('project/.claude/settings.json', { enabledMcpjsonServers: ['approved'] })
  put('project/.kiro/skills/guide/SKILL.md', '---\nname: policy\n---\nsecret')
  const global = load(),
    project = load(true)
  assert.equal(global.items.filter((x) => x.name === 'helper' && x.agent === 'codex').length, 1)
  assert.equal(pick(global, 'codex', 'helper').origins.length, 2)
  assert.equal(pick(global, 'opencode', 'remote').status, 'configured')
  assert.equal(pick(project, 'opencode', 'remote').status, 'disabled')
  assert.equal(pick(project, 'codex', 'helper').description, 'project version')
  assert.equal(pick(project, 'claude', 'approved').status, 'configured')
  assert.equal(pick(project, 'claude', 'pending').status, 'check')
  assert.equal(pick(project, 'kiro', 'policy').scope, 'project')
  assert.equal(pick(global, 'kiro', 'policy'), undefined)
  assert.doesNotMatch(JSON.stringify(project), /SECRET|secret/)
})
test('malformed config and project links escaping the root are isolated', (t) => {
  const { put, home, root, load } = setup(t)
  put('private.json', { mcpServers: { leak: { command: 'not executed' } } })
  symlinkSync(join(home, 'private.json'), join(root, '.mcp.json'))
  put('.kiro/settings/mcp.json', '{ missing')
  put('.claude/skills/notes/SKILL.md', 'notes')
  const data = load(true)
  assert.equal(data.issues.length, 2)
  assert.equal(pick(data, 'claude', 'leak'), undefined)
  assert.ok(pick(data, 'claude', 'notes'))
})
test('plugins, explicit skill exclusions and per-project Claude settings', (t) => {
  const { put, load, root } = setup(t)
  put(
    '.codex/config.toml',
    '[plugins."tools@example"]\nenabled=true\n[[skills.config]]\npath="~/.codex/skills/test/SKILL.md"\nenabled=false',
  )
  put('.codex/plugins/cache/example/tools/1.2.0/.mcp.json', { mcpServers: { tool: { command: 'example' } } })
  put('.codex/plugins/cache/example/tools/1.2.0/skills/math/SKILL.md', 'guide')
  put('.codex/skills/test/SKILL.md', 'test')
  put('.claude.json', { projects: { [root]: { mcpServers: { db: { command: 'test' } } } } })
  const data = load(true)
  assert.equal(pick(data, 'codex', 'tools:math').status, 'installed')
  assert.equal(pick(data, 'codex', 'tool').protocol, 'stdio')
  assert.equal(pick(data, 'codex', 'test').status, 'disabled')
  assert.equal(pick(data, 'claude', 'db').scope, 'project')
  assert.equal(pick(load(), 'claude', 'db'), undefined)
})
test('inventory requires the local token and a known project ID, and demo stays synthetic', async (t) => {
  const { home, paths, put } = setup(t)
  put('.kiro/settings/mcp.json', { mcpServers: { privateName: { command: 'test' } } })
  const opts = { dir: join(home, 'data'), home, paths, demo: true }
  await sync(opts)
  const { server, key } = createApp(opts)
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port + '/api/inventory'
  const headers = { 'X-ChatRoots': key }
  assert.equal((await fetch(url)).status, 403)
  assert.equal((await fetch(url + '?project=../outside', { headers })).status, 400)
  const data = await (await fetch(url + '?project=hotel_data', { headers })).json()
  assert.equal(new Set(data.items.map((r) => r.agent)).size, 4)
  assert.doesNotMatch(JSON.stringify(data), /privateName/)
})
