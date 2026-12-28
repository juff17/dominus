import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Proc } from '../core/procfs.ts'
import { playwrightServers } from './playwright.ts'

const proc = (pid: number, ppid: number, cmdline: string): Proc => ({ pid, ppid, pgid: pid, start: 0, cmdline })
const ALL = [
  proc(10, 1, 'claude --bg'),
  proc(11, 10, 'npm exec @playwright/mcp@latest'),
  proc(12, 11, 'sh -c playwright-mcp'),
  proc(13, 12, 'node /home/a/.npm/_npx/1/node_modules/.bin/playwright-mcp'),
  proc(14, 13, '/opt/chrome/chrome --headless'),
  proc(20, 10, "/bin/zsh -c grep -r '@playwright/mcp' ."),
  proc(21, 10, 'node /home/a/other-mcp/index.js'),
  proc(30, 1, 'claude --bg'),
  proc(31, 30, 'node /usr/bin/playwright-mcp'),
]

test('only this session’s own Playwright server is found, not a shell that names it or another agent’s', () => {
  assert.deepEqual(playwrightServers(10, ALL), [13])
  assert.deepEqual(playwrightServers(30, ALL), [31])
  assert.deepEqual(playwrightServers(99, ALL), [])
})
