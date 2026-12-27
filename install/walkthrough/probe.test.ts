import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'probe-'))
process.env.AGENT_HUB_LOG_DIR = root
after(() => rmSync(root, { recursive: true, force: true }))
const { aptListsEmpty, electronGlob, needsProfile, packagesCurrent, userPlugins } = await import('./probe.ts')
const logged = (): string => (existsSync(join(root, 'install.log')) ? readFileSync(join(root, 'install.log'), 'utf8') : '')

test('packages and apt lists that aren’t there yet log nothing', () => {
  assert.equal(packagesCurrent(join(root, 'none')), false)
  assert.equal(aptListsEmpty(join(root, 'none')), false)
  assert.equal(logged(), '')
})

test('packages are current only when they were installed after the lockfile last changed', () => {
  const dir = join(root, 'desktop')
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  const [lock, installed] = [join(dir, 'package-lock.json'), join(dir, 'node_modules', '.package-lock.json')]
  for (const file of [lock, installed]) writeFileSync(file, '{}')
  utimesSync(lock, 1000, 1000)
  utimesSync(installed, 2000, 2000)
  assert.equal(packagesCurrent(dir), true)
  utimesSync(lock, 3000, 3000)
  assert.equal(packagesCurrent(dir), false)
})

test('Electron needs a profile only where the system blocks its sandbox and no profile names this Electron', () => {
  const on = (blocked: string, profile: string) => needsProfile('dev', file => (file.startsWith('/proc/') ? `${blocked}\n` : profile))
  assert.equal(on('1', ''), true)
  assert.equal(on('1', 'profile other "/opt/other/electron" {}'), true)
  assert.equal(on('1', `profile dominus-dev "${electronGlob('dev')}" {}`), false)
  assert.equal(on('0', ''), false)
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

test('the login check prints nothing gh says, because auth status shows part of the token', () => {
  const bin = mkdtempSync(join(root, 'bin-'))
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "Token: made-up"\necho "Token: made-up" >&2\nexit 0\n', { mode: 0o755 })
  const code = `const { loggedIn } = await import(${JSON.stringify(new URL('./probe.ts', import.meta.url).href)}); process.stdout.write(String(loggedIn('gh', 'github.com')))`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  assert.equal(r.stdout, 'true', r.stderr)
  assert.doesNotMatch(r.stderr, /made-up/)
})
