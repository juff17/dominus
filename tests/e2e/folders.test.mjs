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
  writeFileSync(join(w.env.CLAUDE_CONFIG_DIR, '.claude.json'), '{}')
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

test('the folders inside one, with ~ as home, and a missing one', async () => {
  const inside = async path => {
    const url = `/v1/folders/inside?path=${encodeURIComponent(path)}`
    const res = await d.call('GET', url)
    assert.equal(res.status, 200)
    assert.deepEqual(check('GET', url, res), [])
    return res.body
  }
  const projects = join(w.root, 'projects')
  mkdirSync(join(projects, 'api', 'src'), { recursive: true })
  const { folders, ...rest } = await inside(projects)
  assert.deepEqual(rest, { path: projects, exists: true, isReadable: true })
  assert.deepEqual(folders.find(f => f.name === 'api'), { name: 'api', isRepoRoot: true, hasFolders: true })
  const home = await inside('~')
  assert.equal(home.path, '~')
  assert.equal(home.exists, true)
  assert.deepEqual(await inside(join(w.root, 'nowhere')), { path: join(w.root, 'nowhere'), exists: false, isReadable: false, folders: [] })
  assert.equal((await inside('projects')).exists, false)
})

test('the files inside one as well, when a file field asks', async () => {
  const dir = join(w.root, 'kube')
  mkdirSync(join(dir, 'cache'), { recursive: true })
  writeFileSync(join(dir, 'config'), '')
  const url = `/v1/folders/inside?path=${encodeURIComponent(dir)}&files=any`
  const res = await d.call('GET', url)
  assert.equal(res.status, 200)
  assert.deepEqual(check('GET', url, res), [])
  assert.deepEqual(res.body.files, [{ name: 'config' }])
  assert.deepEqual(res.body.folders.map(f => f.name), ['cache'])
})
