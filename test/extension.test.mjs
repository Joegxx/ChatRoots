import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sync } from '../apps/start.mjs'
import { loadExtension, extendInventory } from '../apps/extension.mjs'
import { sources } from '../packages/ingest/scan.mjs'

test('only an explicit host can enable an external collector; demo and default stay isolated', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'collector-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const extension = join(dir, 'extra.mjs')
  writeFileSync(
    extension,
    `export default {
 id:'example',label:'Example',
 collect(ctx){ctx.session({id:'s',project:ctx.inbox(),title:'Inbox',time:1,messages:[{id:'a',role:'user',text:'hello'}]})},
 inventory(){return {items:[{type:'mcp',name:'docs',status:'configured',command:'DO-NOT-SEND',env:{path:'DO-NOT-SEND'},url:'DO-NOT-SEND'}]}}
 }`,
  )
  assert.equal(await loadExtension({}), null)
  assert.equal(await loadExtension({ demo: true, extension }), null)
  await assert.rejects(loadExtension({ extension: './local.mjs' }))
  const data = await sync({ extension, dir, plugins: [], failFast: true })
  assert.equal(data.sources.length, 1)
  assert.equal(data.sources[0].sessions, 1)
  assert.match(data.projects[0].id, /^g-/)
  assert.equal(data.projects[0].path, '')
  const inv = await extendInventory({ items: [], issues: [] }, { extension }, { root: null })
  assert.equal(inv.items.length, 1)
  assert.doesNotMatch(JSON.stringify(inv), /DO-NOT-SEND/)
  assert.ok(!sources.some((s) => s.id === 'example'))
})
