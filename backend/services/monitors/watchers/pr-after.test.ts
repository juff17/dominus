import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { file } from '../../../core/contract.ts'
import { records } from '../../../core/json.ts'
import { rulesWith } from '../../../settings/rule-fixtures.test.ts'
import { openEngine } from '../../approvals/kinds.ts'
import { loadNotes, notesPath, prBase } from './babysit.ts'
import { type Box, box, capture } from './fixtures/box.ts'
import { localDesk, proposals } from './fixtures/desk.ts'
import type { MergeRun } from './pr-after.ts'
import type { PrForge, Snap } from './pr-forge.ts'
import { type PrDeps, loadPrState, main } from './pr.ts'
import type { Job } from './forge.ts'
import { PROJECT, pullUrl } from '../../../../tests/fixtures/names.ts'

const URL = pullUrl(91)
const HEAD = 'a'.repeat(40)
const MERGE = 'c'.repeat(40)
const merged: Snap = { state: 'merged', url: URL, title: 'Add pagination', branch: 'feat', base: 'main', sha: HEAD, fork: false, checks: [], comments: [], reviews: [], merged_sha: MERGE }
const job = (id: number, name: string, status: string, o: Partial<Job> = {}): Job => ({ id, name, group: name, job: name, status, url: `https://ci/${id}`, waited: 0, allow_failure: false, ...o })
const run = (...checks: Job[]): MergeRun => ({ checks, runs_open: false, url: '' })

let b: Box
let restore: () => void
before(() => {
  b = box('pr-after')
  restore = b.apply()
})
after(() => {
  restore()
  b.cleanup()
})
let n = 0
let session = ''
beforeEach(() => {
  session = `s${++n}`
})

const rule = (o: { gate?: 'ask' | 'auto'; opt?: string; isOn?: boolean }): void =>
  writeFileSync(b.settings, JSON.stringify({ automations: rulesWith({ 'github-after-monitored-follow': { isOn: true, gate: 'auto', ...o } }) }))

async function watch(runs: (MergeRun | Error)[] | (() => MergeRun), deps: Partial<PrDeps> = {}, tick: () => void = () => {}): Promise<[number, string[], string[]]> {
  const c = capture()
  const asked: string[] = []
  const forge: PrForge = {
    host: 'github.com',
    project: PROJECT,
    cli: 'gh',
    me: async () => 'me',
    problem: () => null,
    snapshot: async () => merged,
    mergeRun: async (sha, base) => {
      asked.push(`${sha.slice(0, 4)}@${base}`)
      const r = typeof runs === 'function' ? runs() : runs.length > 1 ? runs.shift() : runs[0]
      if (!r || r instanceof Error) throw r ?? new Error('no run')
      return r
    },
  }
  const code = await main([URL, '--session', session, '--interval', '15'], { write: c.write, sleep: async () => tick(), parseUrl: () => [forge, 91], findRemote: async () => 'origin', preflight: false, takeLock: async () => ({}), desk: localDesk(), ...deps })
  return [code, c.lines.filter(l => !/^\[(watch|settings)\]/.test(l)), asked]
}

const kept = () => records(loadPrState(`${prBase({ host: 'github.com', project: PROJECT }, 91)}.${session}.json`)?.quiet).map(e => e.line)
const notes = () => loadNotes(notesPath(prBase({ host: 'github.com', project: PROJECT }, 91), session))

test('off, the watch ends at the merge as before', async () => {
  rule({ isOn: false })
  assert.deepEqual(await watch([run()]), [0, [`[merged] ${URL}`], []])
  assert.equal(notes().follows, undefined)
})

test('on, the same watch goes on to the merge commit’s pipeline and ends when it does', async () => {
  rule({})
  const [code, lines, asked] = await watch([run(), run(job(1, 'unit', 'running'), job(2, 'lint', 'running')), run(job(1, 'unit', 'running'), job(2, 'lint', 'success')), run(job(1, 'unit', 'success'), job(2, 'lint', 'success'))])
  assert.equal(code, 0)
  assert.deepEqual(lines, [
    `[merged] ${URL}`,
    '[after] following main for cccccccc until it finishes',
    '[pipeline] passed for cccccccc, 0 of 2 checks failed | unit ✓ · lint ✓',
    '[done] the pipeline on main passed for cccccccc, so the watch ends',
  ])
  assert.deepEqual(kept(), ['[stage] lint passed for cccccccc | unit ⏳ · lint ✓'])
  assert.equal(asked[0], 'cccc@main')
  assert.equal(notes().follows, MERGE)
})

test('a re-arm goes on from where it was and tells nothing twice', async () => {
  rule({})
  const stop = new Error('killed')
  await assert.rejects(watch([run(job(1, 'unit', 'failed'), job(2, 'e2e', 'running')), stop]), /killed/)
  const [code, lines] = await watch([run(job(1, 'unit', 'failed'), job(2, 'e2e', 'success'))])
  assert.equal(code, 0)
  assert.deepEqual(
    lines.map(l => l.split(' ')[0]),
    ['[pipeline]', '[done]'],
  )
})

test('until it passes outlives a failure, until it fails ends at the first one', async () => {
  const failed = run(job(1, 'unit', 'failed'), job(2, 'e2e', 'running'))
  rule({ opt: 'fails' })
  assert.equal((await watch([failed]))[1].at(-1), '[done] unit failed on main, so the watch ends')
  session = 'passes'
  rule({ opt: 'passes' })
  const [, lines] = await watch([failed, run(job(1, 'unit', 'failed'), job(2, 'e2e', 'success')), run(job(3, 'unit', 'success'), job(2, 'e2e', 'success'))])
  assert.equal(lines.at(-1), '[done] the pipeline on main passed for cccccccc, so the watch ends')
  assert.equal(lines.filter(l => l.startsWith('[pipeline] failed')).length, 1)
})

test('a failure that is allowed does not end a watch until the first failure', async () => {
  rule({ opt: 'fails' })
  const [, lines] = await watch([run(job(1, 'flaky', 'failed', { allow_failure: true }), job(2, 'unit', 'running')), run(job(1, 'flaky', 'failed', { allow_failure: true }), job(2, 'unit', 'success'))])
  assert.equal(lines.at(-1), '[done] the pipeline on main passed for cccccccc, so the watch ends')
})

const slowClock = (limit: number) => {
  let steps = 0
  return {
    deps: { now: () => 1_000_000 + (steps * limit) / 20 },
    tick: () => void steps++,
    endedAt: () => steps / 20,
  }
}
const JUST_OVER = 'it ends soon after the limit, and not before'

test('no pipeline in ten minutes, or one still going a day later, ends the watch', async () => {
  rule({})
  const ten = slowClock(10 * 60_000)
  const [, none] = await watch([run()], ten.deps, ten.tick)
  assert.equal(none.at(-1), '[done] no pipeline started on main for cccccccc in 10 minutes, so the watch ends')
  assert.ok(ten.endedAt() > 1 && ten.endedAt() < 1.5, JUST_OVER)
  session = 'long'
  const day = slowClock(24 * 3_600_000)
  const [, long] = await watch([run(job(1, 'unit', 'running'))], day.deps, day.tick)
  assert.equal(long.at(-1), '[done] the pipeline on main is still not done 24 hours on, so the watch ends')
  assert.ok(day.endedAt() > 1 && day.endedAt() < 1.5, JUST_OVER)
})

const engine = openEngine({ postedOn: () => new Set(), treeUsers: () => null })
const waiting = () => proposals().filter(p => p.kind === 'follow')

test('on Ask me, one approval waits, and approving it starts the watch on main', async () => {
  rule({ gate: 'ask', opt: 'passes' })
  let seen = ''
  const tick = () => {
    const [p] = waiting()
    if (!p || seen) return
    seen = p.title
    return engine.approve(p.id)
  }
  const [code, lines, asked] = await watch([run(job(1, 'unit', 'success'))], { sleep: async () => { void tick(); await new Promise(setImmediate) } })
  assert.equal(code, 0)
  assert.equal(seen, 'feat · Watch main: until it passes')
  assert.equal(lines[1], '[after] waiting for the user in Approvals: watch main for cccccccc until it passes?')
  assert.match(lines[2], /^\[approval\] follow \S+ .* approved: this watch goes on/)
  assert.equal(lines[3], '[after] following main for cccccccc until it passes')
  assert.equal(lines.at(-1), '[done] the pipeline on main passed for cccccccc, so the watch ends')
  assert.equal(asked.length, 1)
  assert.deepEqual(waiting(), [])
})

test('rejected, withdrawn or left unanswered, it ends without reading main', async () => {
  rule({ gate: 'ask' })
  const answer = (act: (id: string) => unknown) => ({ sleep: async () => { for (const p of waiting()) await act(p.id); } })
  const [, no, askedNo] = await watch([run()], answer(id => engine.reject(id)))
  assert.match(no.at(-2) ?? '', /rejected by the user: the watch ends/)
  assert.deepEqual([no.at(-1)?.split(' ')[0], askedNo], ['[done]', []])
  session = 'withdrawn'
  const [, gone, askedGone] = await watch([run()], answer(id => engine.withdraw(id)))
  assert.match(gone.at(-1) ?? '', /^\[done\] the question about watching main was withdrawn/)
  session = 'late'
  const two = slowClock(2 * 3_600_000)
  const [, late, askedLate] = await watch([run()], two.deps, two.tick)
  assert.match(late.at(-1) ?? '', /^\[done\] nobody answered about watching main in 2 hours/)
  assert.ok(two.endedAt() > 1 && two.endedAt() < 1.5, JUST_OVER)
  assert.deepEqual([askedGone, askedLate, waiting()], [[], [], []])
})

test('an answer given while no watch ran counts, however late the next watch comes', async () => {
  rule({ gate: 'ask' })
  const stop = new Error('killed')
  await assert.rejects(watch([run()], { sleep: async () => { throw stop } }), /killed/)
  await Promise.all(waiting().map(p => engine.approve(p.id)))
  const [code, lines, asked] = await watch([run(job(1, 'unit', 'success'))], { now: () => Date.now() + 3 * 3_600_000 })
  assert.equal(code, 0)
  assert.equal(lines.at(-1), '[done] the pipeline on main passed for cccccccc, so the watch ends')
  assert.deepEqual([asked.length, waiting()], [1, []])
})

test('a question lost with a reboot is asked again by the next watch', async () => {
  rule({ gate: 'ask' })
  const hub = join(b.run, 'agent-hub')
  mkdirSync(hub, { recursive: true })
  const stop = new Error('killed')
  const killed = { sleep: async () => { throw stop } }
  writeFileSync(join(hub, 'login'), 'before')
  await assert.rejects(watch([run()], killed), /killed/)
  assert.equal(waiting().length, 1)
  rmSync(file('approvals'), { recursive: true })
  writeFileSync(join(hub, 'login'), 'after')
  const [code, lines] = await watch([run(job(1, 'unit', 'success'))], { sleep: async () => void (await Promise.all(waiting().map(p => engine.approve(p.id)))) })
  assert.equal(code, 0)
  assert.equal(lines[0], '[after] waiting for the user in Approvals: watch main for cccccccc until it finishes?')
  assert.equal(lines.at(-1), '[done] the pipeline on main passed for cccccccc, so the watch ends')
  assert.deepEqual(waiting(), [])
})

test('a merge commit the user said no to watching keeps its follows note, so dominusd starts no second monitor on that run either', async () => {
  rule({ gate: 'ask' })
  await watch([run()], { sleep: async () => { for (const p of waiting()) await engine.reject(p.id) } })
  assert.equal(notes().follows, MERGE, 'Keep the follows note when the user says no to watching the merge commit. dominusd reads it for a day to start no second monitor on that run, and a run the user said no to must get none either.')
})

test('when it cannot ask, it says so and ends at the merge', async () => {
  rule({ gate: 'ask' })
  const ask = async () => {
    throw new Error('no folder')
  }
  const [code, lines] = await watch([run()], { desk: { ...localDesk(), ask } })
  assert.equal(code, 0)
  assert.equal(lines.at(-1), "[error] couldn't ask whether to watch main after the merge, so the watch ends: no folder")
})

const KEY = `github.com/${PROJECT}/pipelines/5`
const onRun = (...checks: Job[]): MergeRun => ({ ...run(...checks), pipelines: [KEY] })
function retry(id: string, status: string, more: Record<string, unknown> = {}): void {
  mkdirSync(file('approvals'), { recursive: true })
  writeFileSync(join(file('approvals'), `${id}.json`), JSON.stringify({ id, kind: 'retry', status, session, title: 'Retry job: unit', pr: { key: KEY, isPipeline: true }, job: { id: '1', name: 'unit' }, ...more }))
}

test('a run on main that ends while its retry is scheduled is watched on, and what became of the retry is told', async () => {
  rule({})
  retry('a1', 'scheduled', { reported: true })
  const ended = onRun(job(1, 'unit', 'failed'))
  let polls = 0
  const tick = () => {
    if (++polls === 40) retry('a1', 'done', { result: { message: 'Retried unit' } })
  }
  const again = [onRun(job(9, 'unit', 'running')), onRun(job(9, 'unit', 'success'))]
  const [code, lines] = await watch(() => (polls < 40 ? ended : (again.shift() ?? ended)), {}, tick)
  assert.equal(code, 0)
  assert.deepEqual(lines.slice(2).map(l => l.split(' ')[0]), ['[failed]', '[pipeline]', '[approval]', '[pipeline]', '[done]'])
  assert.equal(lines.at(-1), '[done] the pipeline on main passed for cccccccc, so the watch ends')
})

test('it ends on the failed run once the scheduled retry is settled without running, and says what became of it', async () => {
  rule({})
  retry('a2', 'scheduled', { reported: true })
  let polls = 0
  const tick = () => {
    if (++polls === 40) retry('a2', 'rejected')
  }
  const [code, lines] = await watch([onRun(job(1, 'unit', 'failed'))], {}, tick)
  assert.equal(code, 0)
  assert.ok(polls >= 40, 'ended while the retry was still to run')
  assert.deepEqual(lines.slice(-2), ['[approval] retry a2 (Retry job: unit) rejected by the user; keep it for the briefing', '[done] the pipeline on main failed for cccccccc, so the watch ends'])
})
