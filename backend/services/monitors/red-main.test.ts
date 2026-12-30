import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { ForgeId } from '../../core/forge.ts'
import { SEEDS } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { load } from '../../settings/settings.ts'
import type { HostResult } from './forge.ts'
import { newestSettled, redMain, runsPath } from './red-main.ts'

const root = mkdtempSync(join(tmpdir(), 'red-main-'))
after(() => rmSync(root, { recursive: true, force: true }))
let files = 0

const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
const run = (id: number, conclusion: string, more = {}) => ({ id, name: 'tests', event: 'push', status: conclusion ? 'completed' : 'in_progress', conclusion, run_attempt: 1, display_title: `Commit ${id}`, html_url: `https://github.com/u/app/actions/runs/${id}`, ...more })
const host = { forge: 'gh', host: 'github.com', me: 'me', at: 1, ms: 1, ok: true, prs: [] } as unknown as HostResult

function world({ on = true, projects = [] as string[] } = {}) {
  const base = load(join(root, 'none.json'))
  const automations = SEEDS.map(r => (r.event === 'red' ? { ...r, isOn: on } : r))
  const v: Settings = { ...base, 'monitors.github': true, 'monitors.githubHosts': ['github.com'], 'monitors.gitlab': false, 'monitors.pipelines.projects': projects, automations }
  const s = { runs: [] as object[], isDown: false, calls: [] as string[], notes: new Map<string, [string, string, string]>(), n: 0 }
  const file = join(root, `told-${++files}.json`)
  const make = (login = 'a') =>
    redMain({
      settings: () => v,
      hosts: () => [host],
      checkouts: () => new Map([['github.com/u/app', '/src/app']]),
      call: async (_forge, _host, path) => {
        s.calls.push(path)
        if (s.isDown) throw new Error('down')
        if (path === 'repos/u/app') return { default_branch: 'main' }
        if (path.includes('/jobs')) return { jobs: [{ name: 'api', status: 'completed', conclusion: 'failure' }, { name: 'lint', status: 'completed', conclusion: 'success' }] }
        return { workflow_runs: s.runs }
      },
      note: (title, message, url) => {
        s.notes.set(`n${++s.n}`, [title, message, url])
        return `n${s.n}`
      },
      dropNote: id => void s.notes.delete(id),
      login,
      file,
      now: () => Date.parse('2026-12-26T12:00:00Z'),
      log: quiet,
    })
  return { s, make, file }
}

test('a run that fails on main is told once, with its failed jobs, also after a restart', async () => {
  const { s, make } = world()
  s.runs = [run(2, 'failure'), run(1, 'success')]
  await make().look()
  await make().look()
  assert.deepEqual([...s.notes.values()], [['u/app: tests failed on main', 'Commit 2 · Failed: api', 'https://github.com/u/app/actions/runs/2']])
  assert.equal(s.n, 1)
})

test('a reboot clears the notes, so a run still red is told once more, and its pass clears that note', async () => {
  const { s, make } = world()
  s.runs = [run(2, 'failure')]
  await make().look()
  s.notes.clear()
  await make('b').look()
  await make('b').look()
  assert.deepEqual([...s.notes.keys()], ['n2'])
  s.runs = [run(3, 'success')]
  await make('b').look()
  assert.equal(s.notes.size, 0)
})

test('a note told by a version that saved no login is not told again after the update, but is after the next reboot', async () => {
  const { s, make, file } = world()
  s.runs = [run(2, 'failure')]
  await make().look()
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  for (const x of Object.values<{ login?: string }>(saved.told)) delete x.login
  writeFileSync(file, JSON.stringify(saved))
  s.notes.clear()
  await make().look()
  await make().look()
  assert.equal(s.n, 1)
  await make('b').look()
  assert.deepEqual([...s.notes.keys()], ['n2'])
})

test('the note goes once main passes, and a later failure or a failed rerun is told again', async () => {
  const { s, make } = world()
  const m = make()
  s.runs = [run(2, 'failure')]
  await m.look()
  s.runs = [run(2, 'failure', { run_attempt: 2 })]
  await m.look()
  assert.deepEqual([...s.notes.keys()], ['n2'])
  s.runs = [run(3, 'success'), run(2, 'failure', { run_attempt: 2 })]
  await m.look()
  assert.equal(s.notes.size, 0)
  s.runs = [run(4, 'timed_out'), run(3, 'success')]
  await m.look()
  assert.deepEqual([...s.notes.keys()], ['n3'])
})

test('rerunning the failed run doesn’t clear its note while it runs, whatever an older run says', async () => {
  const { s, make } = world()
  const m = make()
  s.runs = [run(2, 'failure'), run(1, 'success')]
  await m.look()
  for (const again of [run(2, '', { run_attempt: 2 }), run(2, 'cancelled', { run_attempt: 2 })]) {
    s.runs = [again, run(1, 'success')]
    await m.look()
    assert.deepEqual([...s.notes.keys()], ['n1'])
  }
  s.runs = [run(2, 'success', { run_attempt: 3 }), run(1, 'success')]
  await m.look()
  assert.equal(s.notes.size, 0)
})

test('a push run doesn’t clear a nightly failure, since it skips suites, but a full run clears both', async () => {
  const { s, make } = world()
  const m = make()
  const nightly = run(2, 'failure', { event: 'schedule' })
  s.runs = [run(3, 'success'), nightly]
  await m.look()
  assert.deepEqual([...s.notes.keys()], ['n1'])
  s.runs = [run(4, 'failure'), run(3, 'success'), nightly]
  await m.look()
  assert.deepEqual([...s.notes.keys()], ['n1', 'n2'])
  s.runs = [run(5, 'success', { event: 'workflow_dispatch' }), ...s.runs]
  await m.look()
  await m.look()
  assert.deepEqual([s.notes.size, s.n], [0, 2])
})

test('a run still going or canceled says nothing about main, so the failure before it stands', () => {
  const runs = [run(5, ''), run(4, 'cancelled'), run(3, 'failure'), run(2, 'success'), run(6, 'failure', { event: 'pull_request' }), run(1, 'success', { name: 'fuzz' })]
  assert.deepEqual(newestSettled(ForgeId.Gh, { workflow_runs: runs }).map(r => [r.name, r.id, r.isRed]), [['tests', 3, true], ['fuzz', 1, false]])
  const pipelines = [{ id: 9, status: 'failed', source: 'push', updated_at: 'x', web_url: 'https://gl/9' }, { id: 8, status: 'success', source: 'push' }]
  assert.deepEqual(newestSettled(ForgeId.Gl, pipelines).map(r => [r.id, r.isRed, r.url]), [[9, true, 'https://gl/9']])
})

test('only your own runs count, except in the repos listed in Settings', async () => {
  const mine = world()
  await mine.make().look()
  assert.match(mine.s.calls[1], /&actor=me&/)
  const listed = world({ projects: ['github.com/u/app'] })
  await listed.make().look()
  assert.doesNotMatch(listed.s.calls[1], /actor=/)
  assert.match(runsPath({ forge: ForgeId.Gl, project: 'g/app' }, 'main', 'me', 0), /^projects\/g%2Fapp\/pipelines\?ref=main&.*&username=me&/)
})

test('once told, anyone’s run can clear it, such as a teammate’s fix', async () => {
  const { s, make } = world()
  const m = make()
  s.runs = [run(2, 'failure')]
  await m.look()
  s.calls = []
  await m.look()
  assert.equal(s.calls.length, 1)
  assert.doesNotMatch(s.calls[0], /actor=/)
})

test('a note that can’t be recorded is taken back, so a look never piles up copies', async () => {
  const { s, make, file } = world()
  mkdirSync(join(file, 'in-the-way'), { recursive: true })
  s.runs = [run(2, 'failure')]
  await make().look()
  await make().look()
  assert.deepEqual([s.n, s.notes.size], [2, 0])
})

test('with the rule off nothing is read, and a host that is down keeps the note', async () => {
  const off = world({ on: false })
  await off.make().look()
  assert.deepEqual(off.s.calls, [])
  const { s, make } = world()
  const m = make()
  s.runs = [run(2, 'failure')]
  await m.look()
  s.isDown = true
  await m.look()
  assert.equal(s.notes.size, 1)
})
