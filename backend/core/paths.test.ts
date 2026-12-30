import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { claudeBin, stable } from './paths.ts'

const missing = () => {
  throw Object.assign(new Error('no file'), { code: 'ENOENT' })
}

test('claude is AGENT_HUB_CLAUDE, then the first that runs of PATH’s, the saved one and the installers’, then a bare claude', () => {
  const runs = (...ok: string[]) => (p: string) => ok.includes(p)
  const saved = () => '/saved/claude\n'
  assert.equal(claudeBin({ env: { AGENT_HUB_CLAUDE: '/hub/claude' }, read: saved }), '/hub/claude')
  assert.equal(claudeBin({ env: { PATH: '/a:/b' }, read: saved, runnable: runs('/b/claude', '/saved/claude') }), '/b/claude')
  assert.equal(claudeBin({ env: { PATH: '/a' }, read: saved, runnable: runs('/saved/claude') }), '/saved/claude')
  assert.equal(claudeBin({ env: { HOME: '/h' }, read: missing, runnable: runs('/h/.local/bin/claude') }), '/h/.local/bin/claude')
  assert.equal(claudeBin({ env: { HOME: '/h' }, read: missing, runnable: runs('/h/.claude/local/claude') }), '/h/.claude/local/claude')
  assert.equal(claudeBin({ env: {}, read: () => '\n', runnable: () => false }), 'claude')
})

test('a program is named by the current link when that runs, so its path outlives the version', t => {
  const root = mkdtempSync(join(tmpdir(), 'install-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const old = join(root, 'versions', '2.0.0', 'backend', 'bin', 'dominus-env')
  const link = join(root, 'current', 'backend', 'bin')
  assert.equal(stable(old, root), old)
  mkdirSync(link, { recursive: true })
  writeFileSync(join(link, 'dominus-env'), '', { mode: 0o755 })
  assert.equal(stable(old, root), join(link, 'dominus-env'))
})

test('a saved claude path that is missing is normal on a fresh install, so it is not a warning; one that can’t be read is', t => {
  const logs = mkdtempSync(join(tmpdir(), 'paths-'))
  t.after(() => rmSync(logs, { recursive: true, force: true }))
  Object.assign(process.env, { AGENT_HUB_LOG_DIR: logs, AGENT_HUB_LOG_LEVEL: 'debug' })
  const logged = () => readFileSync(join(logs, 'paths.log'), 'utf8')
  claudeBin({ env: {}, read: missing, runnable: () => false })
  assert.match(logged(), /DEBUG paths: no saved claude path/)
  assert.doesNotMatch(logged(), /WARN/)
  claudeBin({ env: {}, read: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) }, runnable: () => false })
  assert.match(logged(), /WARN paths: saved claude path unreadable/)
})
