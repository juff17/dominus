import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Proc } from '../../core/procfs.ts'
import { Nudged } from '../../agents/nudge.ts'
import { reloadPlaywright } from './playwright.ts'

const RULE = '─'.repeat(60)
const caller = { id: 's1', jobId: 'j1', pid: 10, cwd: '/p/app', pane: null }
const server = (pid: number): Proc => ({ pid, ppid: 10, pgid: pid, start: 0, cmdline: 'node /usr/bin/playwright-mcp' })

function claude(before: number[], after: number[], answer = 'Reconnected to plugin:playwright:playwright') {
  let typed = ''
  let isRun = false
  const hidden = async (...args: string[]) => {
    if (args[0] === 'send-keys' && args[3] === '-l') typed = args[4] ?? ''
    if (args.at(-1) === 'Enter') isRun = true
    const box = `${RULE}\n❯ ${isRun ? '' : typed}\n${RULE}\n`
    return { ok: true, out: args[0] === 'capture-pane' ? `${isRun ? answer : ''}\n${box}` : '', err: '', exit: 0 }
  }
  const w = { tabs: hidden, hidden, claude: () => 'claude', sentMs: 1, readyMs: 1 }
  return { reload: () => reloadPlaywright(w, caller, () => (isRun ? after : before).map(server)), typed: () => typed }
}

test('Playwright is reloaded by Claude Code’s own reconnect, and also comes back when it was lost', async () => {
  const running = claude([11], [12])
  assert.equal((await running.reload()).how, Nudged.Sent)
  assert.equal(running.typed(), '/mcp reconnect plugin:playwright:playwright')
  assert.equal((await claude([], [12]).reload()).how, Nudged.Sent)
})

test('a Playwright that is still the old one, or did not come back, is never called reloaded', async () => {
  const typed = 'A Playwright that still holds another environment’s secrets would type that environment’s password into this one.'
  assert.equal((await claude([11], [11]).reload()).how, Nudged.Failed, typed)
  assert.equal((await claude([11], [12], 'Failed to reconnect').reload()).how, Nudged.Failed, typed)
})
