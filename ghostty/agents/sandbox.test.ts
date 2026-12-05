import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Settings are read from a file of the test's own, set before launch.ts
// reads it.
process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'sandbox-test-')), 'settings.json')
const { SANDBOX_FILE, SANDBOX_SETTINGS, launch, sandboxSettings } = await import('./launch.ts')

const file = JSON.parse(readFileSync(SANDBOX_FILE, 'utf8'))
const sandbox = file.sandbox
const STATE = '~/.local/state/agent-hub'

// settings.json holds viewer mode commands that run outside the sandbox, and
// keys.tmux.conf is sourced into the layout's tmux: a sandboxed agent that
// could write either could run anything unsandboxed. One that could make the
// settings lock could hold every settings change off.
test('a sandboxed agent may write the hub state folder but not the files that run commands', () => {
  assert.ok(sandbox.filesystem.allowWrite.includes(STATE))
  for (const name of ['settings.json', 'settings.json.lock', 'keys.tmux.conf', 'monitors', 'tickets']) {
    assert.ok(sandbox.filesystem.denyWrite.includes(`${STATE}/${name}`), `${name} is write-protected`)
  }
})

// A Unix socket open to the agent reaches the layout's tmux servers, which
// run anything they're told outside the sandbox.
test('Unix sockets are closed unless Allow local sockets is on', () => {
  assert.equal(sandbox.network.allowAllUnixSockets, false)
  assert.equal(sandboxSettings(false), SANDBOX_SETTINGS)
})

test('with local sockets allowed, an agent gets the same settings with sockets open and nothing else changed', () => {
  const open = JSON.parse(sandboxSettings(true))
  assert.equal(open.sandbox.network.allowAllUnixSockets, true)
  open.sandbox.network.allowAllUnixSockets = false
  assert.deepEqual(open, JSON.parse(SANDBOX_SETTINGS))
})

test('a sandboxed agent may not write the checkout the hub runs from, nor the logs and caches unsandboxed processes trust', () => {
  const s = JSON.parse(SANDBOX_SETTINGS)
  const deny: string[] = s.sandbox.filesystem.denyWrite
  for (const live of ['ghostty', 'hub-plugin']) assert.ok(deny.some(p => p.endsWith(`/${live}`) && !p.startsWith('~')), live)
  for (const p of ['~/.local/state/agent-hub/logs', '~/.local/state/agent-hub/images', '~/.cache/ghostty-layout']) assert.ok(deny.includes(p), p)
  // Its own scripts log apart, where nothing unsandboxed appends.
  assert.match(s.env.AGENT_HUB_LOG_DIR, /\/sandbox-logs$/)
})

const settingsOf = (argv: string[]) => argv[argv.indexOf('--settings') + 1]

test('a sandboxed agent follows Settings › General › Allow local sockets, and a spec can say otherwise', () => {
  const task = { kind: 'task', cwd: '/p', prompt: 'go', sandbox: true } as const
  assert.equal(settingsOf(launch(task).argv), SANDBOX_SETTINGS, 'off by default')
  writeFileSync(process.env.AGENT_HUB_SETTINGS!, JSON.stringify({ 'sandbox.localSockets': true }))
  assert.equal(JSON.parse(settingsOf(launch(task).argv)).sandbox.network.allowAllUnixSockets, true)
  assert.equal(settingsOf(launch({ ...task, localSockets: false }).argv), SANDBOX_SETTINGS)
  // An agent outside the sandbox gets no settings, sockets or not.
  assert.ok(!launch({ ...task, sandbox: false }).argv.includes('--settings'))
  writeFileSync(process.env.AGENT_HUB_SETTINGS!, '{}')
})
