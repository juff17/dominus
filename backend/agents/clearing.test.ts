import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Runner } from '../core/proc.ts'

const { createAgentd, toReview } = await import('./tick.ts')

const BASE = Date.UTC(2026, 10, 10, 12, 0, 0)
const CWD = '/p/gizmo'
const JOB = 'cc11dd22'

for (const isHosted of [true, false])
  test(`an approval waits on through a /clear of its agent ${isHosted ? 'on the hidden server' : 'in a terminal'}, also over a dominusd restart, and goes once the agent does`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'clearing-'))
    const child = spawn('sleep', ['60'], { stdio: 'ignore' })
    t.after(() => {
      child.kill()
      rmSync(root, { recursive: true, force: true })
    })
    const pid = child.pid ?? 0
    const [claude, run] = [join(root, 'claude'), join(root, 'run')]
    for (const dir of [join(claude, 'sessions'), join(run, 'jobs'), join(run, 'approvals'), join(run, 'stopped')]) mkdirSync(dir, { recursive: true })
    const file = join(claude, 'sessions', 'one.json')
    const session = (sessionId: string) => writeFileSync(file, JSON.stringify({ sessionId, pid, cwd: CWD, kind: 'interactive', status: 'idle', startedAt: BASE }))
    const job = (more = {}) => isHosted && writeFileSync(join(run, 'jobs', `${JOB}.json`), JSON.stringify({ id: JOB, coder: 'claude', sessionId: 'before-clear', cwd: CWD, name: 'fix', program: 'claude', args: [], startedAt: BASE, ...more }))
    let isLive = true
    const runner: Runner = async ([, , , sub, ...args]) => ({ ok: true, out: isHosted && isLive && sub === 'list-panes' && args.at(-1)?.startsWith('#{session_name}') ? `${JOB}\t%1\t${pid}\t0\t\t${CWD}` : '', err: '', exit: 0 })
    const dropped: string[] = []
    let former: unknown[] = []
    const dominusd = () => {
      let clock = BASE
      const d = createAgentd({
        runner,
        now: () => clock,
        claudeDir: claude,
        jobsDir: join(run, 'jobs'),
        run,
        state: run,
        approvals: join(run, 'approvals'),
        scanProcs: () => [],
        listJobs: async () => '[]',
        isClaudeHere: () => true,
        dismiss: async p => {
          dropped.push(p.id)
          return { ok: true, message: '' }
        },
      })
      return async (waits = [0, 0, 11_000, 61_000, 11_000]): Promise<string[]> => {
        for (const ms of waits) {
          clock += ms
          former = (await d.tick()).map(a => a.formerIds)
          await d.jobsListed()
        }
        await new Promise(resolve => setImmediate(resolve))
        return dropped
      }
    }
    const first = dominusd()
    job()
    session('before-clear')
    writeFileSync(join(run, 'approvals', 'p-push.json'), JSON.stringify({ id: 'p-push', kind: 'push', status: 'pending', claude_session: 'before-clear' }))
    assert.deepEqual(await first(), [])
    assert.deepEqual(former, [undefined])
    session('after-clear')
    assert.deepEqual(await first(), [], 'its agent is still there')
    assert.deepEqual(former, [['before-clear']])
    const marks = ['viewed', 'flags'].map(name => join(run, name))
    for (const dir of marks) {
      mkdirSync(dir)
      for (const id of ['before-clear', 'someone-gone']) writeFileSync(join(dir, `${id}.json`), '{}')
    }
    await first([601_000, 25 * 3600_000, 601_000])
    assert.deepEqual(marks.map(dir => readdirSync(dir)), [['before-clear.json'], ['before-clear.json']], 'what you marked Viewed and its flags stay')
    const next = dominusd()
    assert.deepEqual(await next(), [], 'dominusd restarted')
    assert.deepEqual(former, [['before-clear']])
    isLive = false
    rmSync(file)
    job({ sessionId: 'after-clear', stoppedByUser: true, endedAt: BASE })
    assert.ok((await next()).includes('p-push'), 'its agent is gone')
  })

test('the files left to review are counted with what was Viewed before a /clear', () => {
  const resting = { id: 'after-clear', cwd: CWD, state: 'idle', since: 1, monitors: [] } as unknown as Parameters<typeof toReview>[0][number]
  assert.deepEqual(toReview([resting, { ...resting, formerIds: ['before-clear'] }]).map(a => a.formerIds), [undefined, ['before-clear']])
})
