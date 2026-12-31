import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'

import { createHolds } from '../agents/holds.ts'
import type { BgChild, LaunchPlan } from '../agents/launch.ts'

const own = mkdtempSync(join(tmpdir(), 'launch-'))
after(() => rmSync(own, { recursive: true, force: true }))
Object.assign(process.env, { CLAUDE_CONFIG_DIR: own, XDG_STATE_HOME: own, XDG_RUNTIME_DIR: own })
delete process.env.PLAYWRIGHT_MCP_SECRETS_FILE
const { startInBackground } = await import('./launch.ts')

const again = async () => ({ isOk: true, message: '' })
const log = { info: () => {}, error: () => {} }
const plan = (p: Partial<LaunchPlan>): LaunchPlan => ({ cwd: '/p', argv: ['claude', '--bg', 'hi'], name: 'a', ...p })

test("a sandboxed start the host can't run is refused before claude is spawned, with the plan's sockets", async () => {
  const asked: boolean[] = []
  const w = {
    spawn: () => assert.fail('spawned'),
    claude: '/bin/claude',
    log,
    sandboxHost: (sockets: boolean) => (asked.push(sockets), 'set the sandbox up'),
  }
  const r = await startInBackground(w, plan({ sandboxed: true, localSockets: true }), '/p', { id: 'a', kind: 'agent', again })
  assert.deepEqual([r.ran, r.err, r.refused, asked], [false, 'set the sandbox up', 'set the sandbox up', [true]])
})

test('an unsandboxed start never asks the host', async () => {
  const w = { spawn: () => child(0, 'backgrounded · job1'), claude: '/bin/claude', log, sandboxHost: () => assert.fail('asked') }
  const r = await startInBackground(w, plan({}), '/p', { id: 'a', kind: 'agent', again })
  assert.deepEqual([r.ran, r.jobId, r.refused], [true, 'job1', undefined])
})

test('a failed start logs its options, never the prompt or the system prompt', async () => {
  const logged: unknown[] = []
  const w = { spawn: () => assert.fail('spawned'), claude: '/bin/claude', sandboxHost: () => null, log: { ...log, error: (_: string, fields?: object) => void logged.push(fields) } }
  await startInBackground(w, plan({ argv: ['claude', '--bg', '--model', 'opus', '--append-system-prompt', 'my rules', 'my prompt'], refused: 'no' }), '/p', { id: 'a', kind: 'agent', again })
  assert.deepEqual(logged, [{ id: 'a', cmd: ['claude', '--bg', '--model', 'opus', '--append-system-prompt', '…'], err: 'no' }])
})

function child(exit: number, out: string): BgChild {
  const made = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
  setImmediate(() => {
    made.stderr.emit('data', out)
    made.emit('close', exit)
  })
  return made as unknown as BgChild
}

test('a start of any kind in an untrusted repo is held, then starts once the repo is trusted', async () => {
  const trusted = new Set<string>()
  let spawned = 0
  const holds = createHolds({ now: () => 1, isTrusted: d => trusted.has(d), trust: d => void trusted.add(d), log })
  const spawn = () => {
    spawned++
    return trusted.has('/no/repo') ? child(0, 'backgrounded · job1\n') : child(1, 'Workspace not trusted. Run `claude` in /no/repo once and accept the trust prompt, then retry.\n')
  }
  for (const kind of ['agent', 'monitor'] as const) {
    trusted.clear()
    spawned = 0
    const go = async (): Promise<{ isOk: boolean; message: string }> => {
      const r = await startInBackground({ spawn, claude: '/bin/claude', sandboxHost: () => null, log, holds }, plan({}), '/no/repo', { id: kind, kind, title: `the ${kind}`, isAuto: true, again: go })
      return { isOk: !r.err, message: r.refused ?? r.jobId }
    }
    assert.deepEqual(await go(), { isOk: false, message: `Claude doesn’t trust /no/repo yet. Trust it on the Board to start the ${kind}` })
    assert.equal((await go()).isOk, false)
    assert.equal(spawned, 1, 'an automatic start that waits runs no claude')
    assert.deepEqual(await holds.trust(holds.list()[0].id), { isOk: true, message: 'job1' })
    assert.deepEqual(holds.list(), [])
  }
})

test('a start that works clears what waited for it', async () => {
  const dropped: string[] = []
  const holds = { hold: () => assert.fail('held'), waiting: () => null, drop: (key: string) => void dropped.push(key) }
  await startInBackground({ spawn: () => child(0, 'backgrounded · job1'), claude: '/bin/claude', sandboxHost: () => null, log, holds }, plan({}), '/no/repo', { id: 'x', kind: 'agent', again })
  assert.deepEqual(dropped, ['x\na'])
})

test('an agent that can take an environment starts with an empty place for one, and one that can’t starts as planned', async () => {
  const sent: string[][] = []
  const w = { spawn: (_: string, args: string[]) => (sent.push(args), child(0, 'backgrounded · job1')), claude: '/bin/claude', sandboxHost: () => null, log }
  const argv = ['claude', '--bg', '--settings', JSON.stringify({ env: { A: '1' } }), 'hi']
  await startInBackground(w, plan({ argv, takesEnvironment: true }), '/p', { id: 'a', kind: 'agent', again })
  const { env } = JSON.parse(sent[0][2])
  assert.deepEqual([env.A, readFileSync(env.PLAYWRIGHT_MCP_SECRETS_FILE, 'utf8'), typeof env.DOMINUS_TEST_ENV], ['1', '', 'string'])
  assert.deepEqual(JSON.parse(readFileSync(join(dirname(env.PLAYWRIGHT_MCP_SECRETS_FILE), 'job.json'), 'utf8')), { jobId: 'job1' })
  await startInBackground(w, plan({ argv }), '/p', { id: 'a', kind: 'agent', again })
  assert.deepEqual(sent[1], argv.slice(1))
  await startInBackground({ ...w, spawn: (_: string, args: string[]) => (sent.push(args), child(1, 'no')) }, plan({ argv, takesEnvironment: true }), '/p', { id: 'a', kind: 'agent', again })
  assert.equal(existsSync(JSON.parse(sent[2][2]).env.PLAYWRIGHT_MCP_SECRETS_FILE), false, 'an agent that did not start leaves nothing')
})
