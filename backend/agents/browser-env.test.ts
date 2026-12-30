import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'browser-env-')), 'settings.json')
process.env.DOMINUS_CHROME = '/usr/bin/chrome'
const { launch } = await import('./launch.ts')
const { browserOfFlags } = await import('./roles.ts')

const task = { kind: 'task', cwd: '/p', prompt: 'go' } as const
const monitor = { kind: 'monitor', cwd: '/p', skill: 'logs', target: 'petstore' } as const
const set = (isOn: boolean) => writeFileSync(process.env.AGENT_HUB_SETTINGS!, JSON.stringify({ 'general.sessionBrowser': isOn }))
const flagsOf = (argv: string[]) => ['--settings', argv[argv.indexOf('--settings') + 1]]
const envOf = (argv: string[]): Record<string, string> => JSON.parse(flagsOf(argv)[1]).env ?? {}

test('with the setting on, a task gets a browser of its own that Playwright connects to', () => {
  set(true)
  const [a, b] = [launch(task).argv, launch(task).argv]
  const id = browserOfFlags(flagsOf(a))
  assert.match(id, /^[0-9a-f]{32}$/)
  assert.ok(envOf(a).PLAYWRIGHT_MCP_CDP_ENDPOINT.endsWith(`/browser.sock:/cdp/${id}`))
  assert.notEqual(browserOfFlags(flagsOf(b)), id)
  assert.ok(a.some(x => x.includes('Browser tab')), 'the agent is told')
})

test('off, and for a monitor, nothing changes', () => {
  set(false)
  assert.equal(envOf(launch(task).argv).PLAYWRIGHT_MCP_CDP_ENDPOINT, undefined)
  set(true)
  assert.equal(envOf(launch(monitor).argv).PLAYWRIGHT_MCP_CDP_ENDPOINT, undefined)
  assert.equal(browserOfFlags(['--settings', JSON.stringify({ env: { DOMINUS_BROWSER: '../x' } })]), '')
})
