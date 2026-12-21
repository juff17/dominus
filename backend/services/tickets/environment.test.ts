import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Settings } from '../../settings/catalog.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { startModel } from './board.ts'
import { BOARD, SETTINGS, fakeWorld, prefsAt, setup } from './fixtures.test.ts'
import { ticketsService } from './service.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'
const sandboxedArgs = (args: readonly string[]): boolean => 'sandbox' in JSON.parse(args[args.indexOf('--settings') + 1])
const ON_COMMAND_LINE = 'A secret value reached the tester’s command line. Pass only the folder in DOMINUS_TEST_ENV and only secret names in the prompt, because other programs on the machine can read a process’s command line.'
const UNSANDBOXED = 'A reviewer with an environment must run unsandboxed, because the sandbox can’t read its secret values. With Sandbox set to every agent, pickEnvironment must refuse the start, never turn the sandbox off.'

const QA = {
  id: '0123456789ab',
  name: 'QA',
  instructions: 'Use the tenant "qa-bots".\nDelete what you create.',
  values: [
    { name: 'BASE_URL', value: 'https://qa.acme.example', isSecret: false },
    { name: 'PASSWORD', value: 'hunter2-not-real', isSecret: true },
  ],
}

function environmentWorld(t: { after(fn: () => void): void }, settings: Partial<Record<string, unknown>> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  const runs: string[] = []
  w.settings = () => ({ ...SETTINGS, ...settings }) as Settings
  w.environment = id => (id === QA.id ? QA : { gone: true })
  w.testRun = e => {
    runs.push(`open ${e.name} ${e.values.length}`)
    return { env: { DOMINUS_TEST_ENV: '/run/x', PLAYWRIGHT_MCP_SECRETS_FILE: '/run/x/secrets.env' }, claim: job => void runs.push(`claim ${job}`), drop: () => void runs.push('drop') }
  }
  const fx = ticketsService(startModel(setup, prefsAt('/work')), w)
  const claudes = () => spawned.filter(x => x.cmd === 'claude')
  return { w, fx, claudes, runs }
}

test('a reviewer that tests on an environment is told its values and the names of its secrets, and never a secret', async t => {
  const { fx, claudes, runs } = environmentWorld(t, { 'tickets.sandbox': true })
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false, '', QA.id, 'test')
  const args = claudes().at(-1)?.args ?? []
  const prompt = args[args.indexOf('--append-system-prompt') + 1] ?? ''
  assert.match(prompt, /You test on the QA environment, which I picked\. BASE_URL is https:\/\/qa\.acme\.example\./)
  assert.match(prompt, /bin\/dominus-env -- <command>`/)
  assert.match(prompt, /PASSWORD is a secret: you know only the name/)
  assert.match(prompt, /For this environment: Use the tenant "qa-bots"\. Delete what you create\./)
  assert.ok(!args.join('\n').includes('hunter2'), ON_COMMAND_LINE)
  const { env } = JSON.parse(args[args.indexOf('--settings') + 1])
  assert.deepEqual([env.DOMINUS_TICKET_ROLE, env.DOMINUS_TEST_ENV, env.PLAYWRIGHT_MCP_SECRETS_FILE], ['review', '/run/x', '/run/x/secrets.env'])
  assert.equal(sandboxedArgs(args), false, UNSANDBOXED)
  assert.deepEqual(runs, ['open QA 2'])
})

test('a reviewer without an environment gets none of it, and keeps the sandbox switch', async t => {
  const { fx, claudes, runs } = environmentWorld(t)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false)
  const args = claudes().at(-1)?.args ?? []
  assert.ok(!args.join('\n').includes('DOMINUS_TEST_ENV') && !args[args.indexOf('--append-system-prompt') + 1]?.includes('environment, which I picked'))
  assert.deepEqual(runs, [])
})

test('an environment starts nothing when it is gone, unreadable, for a reviewer that only reviews, or every agent must be sandboxed', async t => {
  const { fx, claudes, w } = environmentWorld(t)
  await fx.refresh()
  const ticket = BOARD.unassigned[0]
  assert.equal((await fx.start(ticket, 'review', false, '', 'ffffffffffff')).code, 'not-found')
  assert.equal((await fx.start(ticket, 'review', false, '', QA.id, 'review')).code, 'invalid')
  assert.equal((await fx.start(ticket, 'work', false, '', QA.id)).code, 'invalid')
  w.environment = () => ({ missing: 'PASSWORD', name: 'QA' })
  assert.match((await fx.start(ticket, 'review', false, '', QA.id)).message, /couldn’t read PASSWORD of QA/)
  w.environment = () => QA
  w.settings = () => ({ ...SETTINGS, 'sandbox.agents': 'all' }) as Settings
  assert.equal((await fx.start(ticket, 'review', false, '', QA.id)).code, 'sandboxed', UNSANDBOXED)
  assert.equal(claudes().length, 0, UNSANDBOXED)
})

test('the secrets are cleaned up when the agent does not start', async t => {
  const { fx, runs, w } = environmentWorld(t)
  await fx.refresh()
  const spawn = w.spawn
  w.spawn = (cmd, args, opts) => {
    if (cmd !== 'claude') return spawn(cmd, args, opts)
    const child = new EventEmitter() as ChildProcess
    Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
    setImmediate(() => child.emit('close', 1))
    return child
  }
  assert.equal((await fx.start(BOARD.unassigned[0], 'review', false, '', QA.id)).isOk, false)
  assert.deepEqual(runs, ['open QA 2', 'drop'])
})

test('a column rule’s reviewer takes the rule’s environment, and one that is gone starts nothing and says why', async t => {
  const rule = (env: string) => rulesWith({}, [aRule('jira', 'column', '2', 'review', { board: '42', env })])
  const { fx, claudes, runs } = environmentWorld(t, { automations: rule(QA.id) })
  await fx.refresh()
  assert.ok((await fx.move('ENG-1', '2')).isOk)
  await fx.settled()
  const args = claudes().at(-1)?.args ?? []
  assert.equal(JSON.parse(args[args.indexOf('--settings') + 1]).env.DOMINUS_TEST_ENV, '/run/x')
  assert.match(args[args.indexOf('--append-system-prompt') + 1] ?? '', /You test on the QA environment/)
  assert.deepEqual(runs.slice(0, 1), ['open QA 2'])
  const gone = environmentWorld(t, { automations: rule('ffffffffffff') })
  await gone.fx.refresh()
  assert.ok((await gone.fx.move('ENG-1', '2')).isOk)
  await gone.fx.settled()
  assert.equal(gone.claudes().length, 0)
})
