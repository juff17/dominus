import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { PROJECT, TEAM_PROJECT, GITLAB_HOST, pullUrl } from '../../../tests/fixtures/names.ts'

const root = mkdtempSync(join(tmpdir(), 'quiet-events-'))
process.env.XDG_CACHE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= join(root, 'logs')
const { keepQuiet, quietReader } = await import('./quiet.ts')
const { prBase, saveState } = await import('./shared.ts')
const { emptyTranscript } = await import('../transcript.ts')
type State = import('./shared.ts').State
type Transcript = import('../transcript.ts').Transcript

after(() => rmSync(root, { recursive: true, force: true }))

const run = (task: string, at: number, command: string, ...events: [number, string][]) => ({ task, at, command, description: 'PR', runningAt: at, ended: null, events: events.map(([t, line]) => ({ at: t, line, tag: line.slice(1, line.indexOf(']')) })) })
const transcript = (...runs: ReturnType<typeof run>[]): Transcript => ({ ...emptyTranscript(), monitors: Object.fromEntries(runs.map(r => [r.task, r])) })
const linesOf = (t: Transcript, task: string) => t.monitors[task].events.map(e => e.line)
const write = (base: string, session: string, ...lines: [number, string][]) => {
  const state: State = { events: new Set() }
  for (const [at, line] of lines) keepQuiet(state, line, at)
  saveState(`${base}.${session}.json`, state)
}

test('what a watcher kept to itself joins the run it was said in, in order, and the transcript stays as read', () => {
  const command = `/b/dominus-watch-pr '${pullUrl(91)}' -C /p`
  write(prBase({ host: 'github.com', project: PROJECT }, 91), 's1', [5, '[stage] early'], [15, '[stage] lint passed'], [31, '[watch] resumed'])
  const t = transcript(run('a', 10, command, [12, '[watch] attached'], [20, '[failed] unit']), run('b', 30, command), run('c', 1, 'tail -f x'))
  const full = quietReader().withQuiet(t, 's1')
  assert.deepEqual([linesOf(full, 'a'), linesOf(full, 'b'), linesOf(full, 'c')], [['[watch] attached', '[stage] lint passed', '[failed] unit'], ['[watch] resumed'], []])
  assert.equal(full.monitors.b.events[0].tag, 'watch')
  assert.deepEqual([linesOf(t, 'a').length, linesOf(t, 'b').length], [2, 0])
  assert.equal(quietReader().withQuiet(t, 's2'), t, 'another session’s lines are not its own')
})

test('a GitLab watch is found the same way, and a line kept later shows at the next look', () => {
  const base = prBase({ host: GITLAB_HOST, project: TEAM_PROJECT }, 7)
  const t = transcript(run('a', 10, `dominus-watch-pr https://${GITLAB_HOST}/${TEAM_PROJECT}/-/merge_requests/7`))
  const reader = quietReader()
  assert.equal(reader.withQuiet(t, 's1'), t)
  write(base, 's1', [15, '[stage] build passed'])
  assert.deepEqual(linesOf(reader.withQuiet(t, 's1'), 'a'), ['[stage] build passed'])
  write(base, 's1', [15, '[stage] build passed'], [16, '[stage] test passed'])
  assert.deepEqual(linesOf(reader.withQuiet(t, 's1'), 'a'), ['[stage] build passed', '[stage] test passed'])
})

test('only the newest lines are kept, as many as a monitor shows', () => {
  const state: State = { events: new Set() }
  for (let i = 0; i < 60; i++) keepQuiet(state, `[stage] ${i}`, i)
  const kept = state.quiet as { line: string }[]
  assert.deepEqual([kept.length, kept[0].line, kept.at(-1)?.line], [50, '[stage] 10', '[stage] 59'])
})

test('what a watcher kept to itself after the clock was set back joins the run that says it', () => {
  const command = `/b/dominus-watch-pr '${pullUrl(92)}' -C /p`
  const now = 10_000_000
  write(prBase({ host: 'github.com', project: PROJECT }, 92), 's1', [now - 5000, '[stage] lint passed'])
  const t = transcript(run('a', now + 3_600_000, command))
  assert.deepEqual(linesOf(quietReader().withQuiet(t, 's1', now), 'a'), ['[stage] lint passed'])
})
