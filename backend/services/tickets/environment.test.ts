import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Settings } from '../../settings/catalog.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { startModel } from './board.ts'
import { BOARD, SETTINGS, fakeWorld, prefsAt, setup } from './fixtures.test.ts'
import { Nudged } from '../nudge.ts'
import { useEnvironment } from './environment.ts'
import { ticketsService } from './service.ts'
import { QA_VALUES } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'
const sandboxedArgs = (args: readonly string[]): boolean => 'sandbox' in JSON.parse(args[args.indexOf('--settings') + 1])
const ON_COMMAND_LINE = 'A secret value reached the tester’s command line. Pass only the folder in DOMINUS_TEST_ENV and only secret names in the prompt, because other programs on the machine can read a process’s command line.'
const UNSANDBOXED = 'A reviewer with an environment must run unsandboxed, because the sandbox can’t read its secret values. With Sandbox set to every agent, pickEnvironment must refuse the start, never turn the sandbox off.'

const QA = {
  id: '0123456789ab',
  name: 'QA',
  instructions: 'Use the tenant "qa-bots".\nDelete what you create.',
  values: QA_VALUES,
}

function environmentWorld(t: { after(fn: () => void): void }, settings: Partial<Record<string, unknown>> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  const runs: string[] = []
  w.settings = () => ({ ...SETTINGS, ...settings }) as Settings
  w.environment = id => (id === QA.id ? QA : { gone: true })
  w.testRun = e => {
    if (!e) throw new Error('a picked environment has values')
    runs.push(`open ${e.name} ${e.values.length}`)
    return { env: { DOMINUS_TEST_ENV: '/run/x', PLAYWRIGHT_MCP_SECRETS_FILE: '/run/x/secrets.env' }, claim: job => void runs.push(`claim ${job}`), drop: () => void runs.push('drop') }
  }
  const s = startModel(setup, prefsAt('/work'))
  const fx = ticketsService(s, w)
  const claudes = () => spawned.filter(x => x.cmd === 'claude')
  return { w, s, fx, claudes, runs }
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

test('an agent is told the command by its current link, which outlives the version it started on', async t => {
  const { fx, claudes } = environmentWorld(t)
  const root = mkdtempSync(join(tmpdir(), 'install-'))
  const was = process.env.DOMINUS_HOME
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    if (was === undefined) delete process.env.DOMINUS_HOME
    else process.env.DOMINUS_HOME = was
  })
  const command = join(root, 'current', 'backend', 'bin', 'dominus-env')
  mkdirSync(join(command, '..'), { recursive: true })
  writeFileSync(command, '', { mode: 0o755 })
  process.env.DOMINUS_HOME = root
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'work', false, '', QA.id)
  assert.ok(claudes().at(-1)?.args.some(a => a.includes(`${command} -- <command>`)))
  const said = await useEnvironment(caller, 'QA', SETTINGS as Settings, chat().io)
  assert.ok('line' in said && said.line.includes(`${command} -- <command>`))
})

test('a worker takes an environment too, outside the sandbox', async t => {
  const { fx, claudes, runs } = environmentWorld(t, { 'tickets.sandbox': true })
  await fx.refresh()
  assert.ok((await fx.start(BOARD.unassigned[0], 'work', false, '', QA.id)).isOk)
  const args = claudes().at(-1)?.args ?? []
  assert.match(args[args.indexOf('--append-system-prompt') + 1] ?? '', /You test on the QA environment, which I picked\./)
  const { env } = JSON.parse(args[args.indexOf('--settings') + 1])
  assert.deepEqual([env.DOMINUS_TICKET_ROLE, env.DOMINUS_TEST_ENV], ['work', '/run/x'])
  assert.equal(sandboxedArgs(args), false, UNSANDBOXED)
  assert.ok(!args.join('\n').includes('hunter2'), ON_COMMAND_LINE)
  assert.deepEqual(runs, ['open QA 2'])
})

test('a reviewer without an environment gets an empty place for one, and in the sandbox not even that', async t => {
  const { fx, claudes, runs } = environmentWorld(t)
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'review', false)
  const args = claudes().at(-1)?.args ?? []
  assert.ok(!args[args.indexOf('--append-system-prompt') + 1]?.includes('environment, which I picked'))
  assert.equal(readFileSync(JSON.parse(args[args.indexOf('--settings') + 1]).env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), '')
  const boxed = environmentWorld(t, { 'tickets.sandbox': true })
  await boxed.fx.refresh()
  await boxed.fx.start(BOARD.unassigned[0], 'review', false)
  const inSandbox = boxed.claudes().at(-1)?.args ?? []
  assert.equal(sandboxedArgs(inSandbox), true)
  assert.ok(!inSandbox.join('\n').includes('DOMINUS_TEST_ENV'))
  assert.deepEqual(runs, [])
})

test('an environment starts nothing when it is gone, unreadable, for a reviewer that only reviews, or every agent must be sandboxed', async t => {
  const { fx, claudes, w } = environmentWorld(t)
  await fx.refresh()
  const ticket = BOARD.unassigned[0]
  assert.equal((await fx.start(ticket, 'review', false, '', 'ffffffffffff')).code, 'not-found')
  assert.equal((await fx.start(ticket, 'review', false, '', QA.id, 'review')).code, 'invalid')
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
  assert.deepEqual([gone.s.failed['ENG-1']?.role, gone.s.failed['ENG-1']?.message], ['review', 'That environment is gone.'])
})

const caller = { id: 's-1', jobId: 'job-1', pid: 42, cwd: '/p/app', pane: null }
const RUN_ID = '0123456789abcdef'
function chat(o: { hasSlot?: boolean; reload?: () => Promise<Nudged> } = {}) {
  const done: string[] = []
  const io = {
    list: () => [{ id: QA.id, name: 'QA' }, { id: 'ffffffffffff', name: 'QA 2' }],
    environment: (id: string) => (id === QA.id ? QA : { gone: true as const }),
    set: (owner: { id: string }, e: { name: string }) => {
      done.push(`set ${owner.id} ${e.name}`)
      return { id: RUN_ID, hasSlot: o.hasSlot ?? true }
    },
    reload: async (a: { pid: number }) => {
      done.push(`reload ${a.pid}`)
      return o.reload?.() ?? { how: Nudged.Sent, err: '' }
    },
  }
  const use = async (name: string, v: Record<string, unknown> = {}) => {
    const r = await useEnvironment(caller, name, { ...SETTINGS, ...v } as Settings, io)
    return 'line' in r ? r.line : (r.code ?? r.message)
  }
  return { use, done, io }
}

test('an environment named in the chat is set, then the browser reloads, and the agent is told how to use it without a secret', async () => {
  const { use, done } = chat()
  const line = await use(' qa ')
  assert.match(line, /^You test on the QA environment, which I picked\./)
  assert.match(line, /bin\/dominus-env -- <command>`/)
  assert.match(line, /type a secret's name exactly, such as PASSWORD/)
  assert.match(line, /replaces any environment/)
  assert.ok(!line.includes('hunter2'))
  assert.deepEqual(done, ['set s-1 QA', 'reload 42'])
})

test('when the browser can’t get the new secrets, the agent is told never to type a name into it', async () => {
  const typed = 'A Playwright that still holds another environment’s secrets would type that environment’s password into this one.'
  const late = chat({ hasSlot: false })
  const line = await late.use('QA')
  assert.match(line, new RegExp(`dominus-env --run ${RUN_ID} -- <command>`))
  assert.match(line, /never type a secret's name/, typed)
  assert.deepEqual(late.done, ['set s-1 QA'], 'its browser is left alone')
  assert.match(await chat({ reload: async () => Promise.reject(new Error('no /proc')) }).use('QA'), /never type a secret's name/, typed)
  for (const how of [Nudged.Busy, Nudged.Failed, Nudged.NoWay]) assert.match(await chat({ reload: async () => ({ how, err: 'x' }) }).use('QA'), /never type a secret's name/, typed)
})

test('a name that isn’t exactly one of the environments sets nothing and lists them', async () => {
  const { use, done, io } = chat()
  const r = await useEnvironment(caller, 'prod', SETTINGS as Settings, io)
  assert.ok('isOk' in r)
  assert.match(r.message, /No environment is called prod\. There are: QA, QA 2\./)
  assert.equal(await use('QA E'), 'not-found')
  assert.equal(await use('QA', { 'sandbox.agents': 'all' }), 'sandboxed')
  assert.deepEqual(done, [])
})
