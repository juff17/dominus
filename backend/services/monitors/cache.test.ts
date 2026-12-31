import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'monitors-cache-'))

const { configuredHosts, inUse } = await import('../../clients/forge/hosts.ts')

test('the hosts asked: each switched-on forge’s, GitHub’s then GitLab’s', () => {
  const lists = { 'monitors.githubHosts': ['github.com'], 'monitors.gitlabHosts': ['gl.example'] }
  const gh = { forge: 'gh', host: 'github.com' }
  const gl = { forge: 'gl', host: 'gl.example' }
  assert.deepEqual(configuredHosts({ ...lists, 'monitors.github': true, 'monitors.gitlab': true }), [gh, gl])
  assert.deepEqual(configuredHosts({ ...lists, 'monitors.github': true, 'monitors.gitlab': false }), [gh])
  assert.deepEqual(configuredHosts({ ...lists, 'monitors.github': false, 'monitors.gitlab': true }), [gl])
  assert.deepEqual(configuredHosts({ ...lists, 'monitors.github': false, 'monitors.gitlab': false }), [])
})

test('a forge switched off shows nothing it fetched, at once', () => {
  const both = [
    { forge: 'gh', host: 'github.com', n: 1 },
    { forge: 'gl', host: 'gl.example', n: 2 },
  ]
  const lists = { 'monitors.githubHosts': ['github.com'], 'monitors.gitlabHosts': ['gl.example'] }
  assert.deepEqual(inUse(both, { ...lists, 'monitors.github': false, 'monitors.gitlab': true }), [both[1]])
  assert.deepEqual(inUse(both, { ...lists, 'monitors.github': true, 'monitors.gitlab': false }), [both[0]])
})
