import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { claudeBin } from './paths.ts'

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

test('a saved claude path that is missing is normal on a fresh install, so it is not a warning', () => {
  claudeBin({ env: {}, read: missing, runnable: () => false })
  const logged = (() => {
    try {
      return readFileSync(join(process.env.AGENT_HUB_LOG_DIR!, 'paths.log'), 'utf8')
    } catch {
      return ''
    }
  })()
  assert.doesNotMatch(logged, /WARN/)
})
