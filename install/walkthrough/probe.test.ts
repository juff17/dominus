import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'probe-'))
process.env.AGENT_HUB_LOG_DIR = root
after(() => rmSync(root, { recursive: true, force: true }))
const { aptListsEmpty, packagesCurrent, userPlugins } = await import('./probe.ts')
const logged = (): string => (existsSync(join(root, 'install.log')) ? readFileSync(join(root, 'install.log'), 'utf8') : '')

test('packages and apt lists that aren’t there yet log nothing', () => {
  assert.equal(packagesCurrent(join(root, 'none')), false)
  assert.equal(aptListsEmpty(join(root, 'none')), false)
  assert.equal(logged(), '')
})

test('a plugin list Claude Code can’t give is logged, because every plugin then looks missing', () => {
  const claude = join(root, 'claude')
  writeFileSync(claude, '#!/bin/sh\necho not logged in >&2; exit 3\n')
  chmodSync(claude, 0o755)
  assert.deepEqual(userPlugins(claude), new Set())
  assert.match(logged(), /WARN install: plugin list unreadable, so every plugin counts as missing \{.*"exit":3,"err":"not logged in"/)
})

test('apt lists that can’t be read are logged', () => {
  writeFileSync(join(root, 'lists'), '')
  assert.equal(aptListsEmpty(join(root, 'lists')), false)
  assert.match(logged(), /WARN install: apt lists unreadable \{/)
})
