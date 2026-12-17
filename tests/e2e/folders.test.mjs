import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('check a folder: a repo, a folder inside one, a plain folder and a missing one', async () => {
  const of = async path => {
    const url = `/v1/folders/check?path=${encodeURIComponent(path)}`
    const res = await d.call('GET', url)
    assert.deepEqual(check('GET', url, res), [])
    return res.body
  }
  const api = join(w.root, 'projects', 'api')
  mkdirSync(join(api, 'src'), { recursive: true })
  writeFileSync(join(api, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'db' } } }))
  assert.deepEqual(await of(api), { path: api, exists: true, isGitRepo: true, untrusted: { folder: realpathSync(api), brings: [{ what: '1 MCP server', file: '.mcp.json' }] } })
  assert.deepEqual(await of(join(api, 'src')), { path: join(api, 'src'), exists: true, isGitRepo: true, untrusted: { folder: realpathSync(api), brings: [{ what: '1 MCP server', file: '.mcp.json' }] } })
  assert.deepEqual(await of(join(w.root, 'projects')), { path: join(w.root, 'projects'), exists: true, isGitRepo: false, untrusted: { folder: realpathSync(join(w.root, 'projects')), brings: [] } })
  assert.deepEqual(await of(join(w.root, 'nowhere')), { path: join(w.root, 'nowhere'), exists: false, isGitRepo: false, untrusted: null })
})
