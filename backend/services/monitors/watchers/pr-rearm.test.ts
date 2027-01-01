import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { records } from '../../../core/json.ts'
import { rulesWith } from '../../../settings/rule-fixtures.test.ts'
import { loadNotes, notesPath, prBase, setNotes } from './babysit.ts'
import { type Box, box, capture } from './fixtures/box.ts'
import { localDesk } from './fixtures/desk.ts'
import type { Job } from './forge.ts'
import type { PrForge, Snap } from './pr-forge.ts'
import { type PrDeps, loadPrState, main } from './pr.ts'
import { PROJECT, pullUrl } from '../../../../tests/fixtures/names.ts'

const URL = pullUrl(91)
const HEAD = 'a'.repeat(40)
const MERGE = 'c'.repeat(40)
const BASE = { host: 'github.com', project: PROJECT }
const KILLED = new Error('killed')
const snap = (o: Partial<Snap> = {}): Snap => ({ state: 'open', url: URL, title: 'Add pagination', branch: 'feat', base: 'main', sha: HEAD, fork: false, checks: [], comments: [], reviews: [], ...o })
const job = (id: number, name: string, status: string): Job => ({ id, name, group: name, job: name, status, url: `https://ci/${id}`, waited: 0, allow_failure: false })

let b: Box
let restore: () => void
beforeEach(() => {
  b = box('pr-rearm')
  restore = b.apply()
})
afterEach(() => {
  restore()
  b.cleanup()
})

type Arm = { session?: string; interval?: string; snaps?: Snap[]; cli?: PrForge['cli']; runs?: Job[][]; deps?: Partial<PrDeps>; argv?: string[] }
async function arm({ session = 's1', interval = '60', snaps = [snap()], cli = 'gh', runs = [], deps = {}, argv = [] }: Arm = {}): Promise<string[]> {
  const c = capture()
  const next = <T>(all: T[]): T => {
    const one = all.shift()
    if (one === undefined) throw KILLED
    return one
  }
  const forge: PrForge = { ...BASE, cli, me: async () => 'me', problem: () => null, snapshot: async () => next(snaps), mergeRun: async () => ({ checks: next(runs), runs_open: false, url: '' }) }
  const watched = main([URL, '--session', session, '--interval', interval, ...argv], { write: c.write, sleep: async () => {}, parseUrl: () => [forge, 91], findRemote: async () => 'origin', preflight: false, takeLock: async () => ({}), desk: localDesk(), ...deps })
  await watched.catch(err => assert.equal(err, KILLED))
  return c.lines
}
const tags = (lines: readonly string[]): string[] => lines.map(l => l.split(' ')[0])
const kept = (session = 's1'): string[] => records(loadPrState(`${prBase(BASE, 91)}.${session}.json`)?.quiet).map(e => String(e.line))
const rules = (...a: Parameters<typeof rulesWith>): void => writeFileSync(b.settings, JSON.stringify({ automations: rulesWith(...a) }))

for (const cli of ['gh', 'glab'] as const) {
  test(`a re-arm with nothing new says nothing, and the app still hears that it resumed (${cli})`, async () => {
    const full = () =>
      snap({
        checks: [job(3, 'unit', 'failed'), job(5, 'go', 'manual')],
        comments: [{ id: 'rc:1', author: 'alice', where: '', body: 'nit', url: 'u', resolved: false, thread: null }],
        reviews: [{ id: 'rv:1', author: 'bob', state: 'approved', url: 'u' }],
        behind: 1,
        needs_rebase: true,
        conflict: true,
      })
    assert.deepEqual(tags(await arm({ cli, snaps: [full()] })), ['[watch]', '[settings]', '[conflict]', '[behind]', '[failed]', '[manual]', '[review]', '[comment]'])
    setNotes(notesPath(prBase(BASE, 91), 's1'), ['lease_sha=abc'])
    assert.deepEqual(await arm({ cli, snaps: [full()] }), [])
    const [resumed, ...more] = kept()
    assert.deepEqual(more, [])
    assert.ok(resumed.startsWith(`[watch] resumed ${URL}`))
    assert.ok(resumed.endsWith('| saved: lease_sha abc, branch feat, remote origin, base main, base_remote origin'), resumed)
    assert.deepEqual(tags(await arm({ cli, snaps: [snap({ state: 'closed' })] })), ['[closed]'])
  })
}

test('a re-arm tells the option or the settings that changed, each once, and a new session hears both', async () => {
  const interval = '90'
  assert.deepEqual(tags(await arm()), ['[watch]', '[settings]'])
  assert.deepEqual(tags(await arm({ interval })), ['[watch]'])
  rules({ 'github-comment-rest-fix': { act: 'reply' } })
  assert.deepEqual(tags(await arm({ interval })), ['[settings]'])
  assert.deepEqual(tags(await arm({ interval })), [])
  assert.deepEqual(tags(await arm({ interval, snaps: [snap({ base: 'release' })] })), ['[watch]'])
  assert.deepEqual(tags(await arm({ interval, session: 's2' })), ['[watch]', '[settings]'])
})

test('settings told while the PR was not read again are not told once more by the next watch', async () => {
  const at = 1_000_000
  const deps: Partial<PrDeps> = {
    now: () => at,
    hosts: () => [{ forge: 'gh', host: 'github.com', me: 'me', at, ms: 1, ok: true, prs: [{ number: 91, repo: PROJECT, mark: 'm1' }] }] as never,
  }
  let looks = 0
  const sleep = async () => {
    looks++
    if (looks === 31) rules({ 'github-comment-rest-fix': { act: 'reply' } })
    if (looks === 91) throw KILLED
  }
  assert.deepEqual(tags(await arm({ deps: { ...deps, sleep } })), ['[watch]', '[settings]', '[settings]'])
  assert.deepEqual(await arm(), [])
})

test('after the merge a re-arm says nothing either, until the pipeline on the base has news', async () => {
  rules({ 'github-after-monitored-follow': { isOn: true, gate: 'auto' } })
  const going = [job(1, 'unit', 'running'), job(2, 'lint', 'running')]
  assert.deepEqual(tags(await arm({ snaps: [snap({ state: 'merged', merged_sha: MERGE })], runs: [going] })), ['[watch]', '[settings]', '[merged]', '[after]'])
  assert.deepEqual(await arm({ runs: [going, [job(1, 'unit', 'running'), job(2, 'lint', 'success')]] }), [])
  assert.deepEqual(kept(), [`[watch] resumed ${URL}, merged, watching main at ${MERGE} after the merge, polling every 60s`, '[stage] lint passed for cccccccc | unit ⏳ · lint ✓'])
  assert.deepEqual(tags(await arm({ interval: '90', runs: [[job(1, 'unit', 'failed'), job(2, 'lint', 'success')]] })), ['[watch]', '[failed]', '[pipeline]', '[done]'])
})

test('--recall tells the saved facts and the settings again, and reads no PR', async () => {
  const argv = ['--recall']
  const [saved, settings] = await arm({ argv, snaps: [] })
  assert.equal(saved, '[saved] nothing')
  assert.match(settings, /^\[settings\] comment rules, /)
  setNotes(notesPath(prBase(BASE, 91), 's1'), ['lease_sha=abc', 'options=skip rebase, until the pipeline passes'])
  assert.deepEqual(await arm({ argv, snaps: [] }), ['[saved] lease_sha abc, options skip rebase, until the pipeline passes', settings])
  assert.deepEqual(loadNotes(notesPath(prBase(BASE, 91), 's1')).options, 'skip rebase, until the pipeline passes')
  assert.deepEqual(tags(await arm()), ['[watch]', '[settings]'], 'asking is not being told, so the watch still says both')
})

test('a PR moved to another base while it is watched has the new base saved and told once, and keeps what the session saved', async () => {
  const path = notesPath(prBase(BASE, 91), 's1')
  let polls = 0
  let saved: Record<string, string> = {}
  const sleep = async () => {
    if (++polls === 1) setNotes(path, ['remote=fork'])
    saved = loadNotes(path)
  }
  const on = (base: string) => snap({ base })
  const lines = await arm({ interval: '2', snaps: [on('step-1'), on('main'), on('main')], deps: { sleep } })
  assert.deepEqual([saved.branch, saved.base, saved.remote], ['feat', 'main', 'fork'])
  assert.deepEqual(lines.filter(l => l.startsWith('[watch]')).slice(1), ['[watch] the PR goes into main now, not step-1: branch feat -> main'])
  assert.deepEqual(await arm({ interval: '2', snaps: [on('main')] }), [])
})
