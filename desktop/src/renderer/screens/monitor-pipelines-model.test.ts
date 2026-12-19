import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pipelinesOf, statusOf } from './monitor-pipelines-model.ts'

const URL = 'https://github.com/u/gad/pull/91'
const A = 'aaaaaaaa'
const C = 'cccccccc'
const run = (...lines: string[]) => [{ task: 't', startedAt: 1, ended: null, events: lines.map((line, i) => ({ at: i + 1, line, tag: line.match(/^\[([a-z-]+)\]/)?.[1] ?? '' })) }]
const seen = (...lines: string[]) => pipelinesOf(run(...lines), null).map(p => [p.name, p.sha, p.at, p.checks.map(c => `${c.name}${c.mark}`).join(' ')])
const attached = `[watch] attached ${URL} "Add: pages", branch feat -> main, head ${'a'.repeat(40)}, remote origin, 0 open comment(s), polling every 60s`

test('a PR’s checks are those of its newest head, as its monitor last told them', () => {
  assert.deepEqual(seen(attached), [])
  assert.deepEqual(seen(attached, `[stage] lint passed for ${A} | lint ✓ · unit ⏳`, '[failed] unit id=3 https://ci/3 | lint ✓ · unit ✗'), [['PR checks', A, 3, 'lint✓ unit✗']])
  assert.deepEqual(seen(attached, `[stage] lint passed for ${A} | lint ✓ · unit ⏳`, '[push] head moved to bbbbbbbb'), [])
  assert.deepEqual(seen(attached, `[stage] lint passed for ${A} | lint ✓`, '[push] head moved to bbbbbbbb', '[stage] unit passed for bbbbbbbb | lint ⏳ · unit ✓'), [['PR checks', 'bbbbbbbb', 4, 'lint⏳ unit✓']])
})

test('after the merge the base branch’s pipeline comes first, above the PR’s own', () => {
  const lines = [attached, `[pipeline] passed for ${A} in 5m, 0 of 2 checks failed | lint ✓ · unit ✓`, `[merged] ${URL}`, `[after] following main for ${C} until it finishes`]
  assert.deepEqual(seen(...lines), [['main after the merge', C, 4, ''], ['PR checks', A, 2, 'lint✓ unit✓']])
  const deploy = '[manual] deploy:prod id=9 https://ci/9 | build ✓ · deploy:prod ⏸'
  assert.deepEqual(seen(...lines, `[stage] build passed for ${C} | build ✓ · deploy:prod`, deploy)[0], ['main after the merge', C, 6, 'build✓ deploy:prod⏸'])
})

test('a watch armed again goes on with the same pipelines', () => {
  const [first] = run(attached, `[stage] lint passed for ${A} | lint ✓ · unit ⏳`)
  const [again] = run(`[watch] resumed ${URL} "Add: pages", branch feat -> main, head ${'a'.repeat(40)}, remote origin, 0 open comment(s), polling every 60s`)
  assert.equal(pipelinesOf([first, again], null)[0].checks.length, 2)
  const [merged] = run(`[watch] resumed ${URL}, merged, watching main at ${'c'.repeat(40)} after the merge, polling every 60s`, `[stage] build passed for ${C} | build ✓`)
  assert.deepEqual(pipelinesOf([first, merged], null).map(p => p.name), ['main after the merge', 'PR checks'])
})

test('a pipeline with no PR is named for itself and its branch', () => {
  const line = `[watch] attached https://github.com/u/gad/actions/runs/5 "tests" on main at ${C}, pending, until it finishes, polling every 30s | lint ⏳ · unit`
  assert.deepEqual(seen(line, '[stage] lint passed | lint ✓ · unit ⏳'), [['tests on main', C, 2, 'lint✓ unit⏳']])
})

test('with only a last event, or the first ones gone, what it says is still shown', () => {
  const last = { at: 7, tag: 'stage', line: `[stage] lint passed for ${A} | lint ✓ · unit ⏳` }
  assert.deepEqual(pipelinesOf([], last).map(p => [p.name, p.sha, p.at]), [['PR checks', A, 7]])
  assert.deepEqual(pipelinesOf([], { at: 1, tag: 'comment', line: '[comment] @jo: "a | b ✓"' }), [])
  assert.deepEqual(pipelinesOf([], null), [])
})

test('a failed job links to itself, under its stage on GitLab and its group on GitHub', () => {
  const urls = (line: string) => pipelinesOf(run(`[stage] x passed for ${A} | test ✗ · e2e ✓`, line), null)[0].checks.map(c => c.url)
  assert.deepEqual(urls('[failed] unit (stage test) (allowed to fail) id=3 https://ci/3 | test ✗ · e2e ✓'), ['https://ci/3', ''])
  assert.deepEqual(urls('[failed] test / unit (26) id=4 https://ci/4 | test ✗ · e2e ✓'), ['https://ci/4', ''])
})

test('a pipeline’s state in words: what failed, what waits for you, or how far it is', () => {
  const said = (s: string) => statusOf(s.split(' ').filter(Boolean).map(x => ({ name: x.slice(0, -1), mark: x.slice(-1) as '✓' })))
  assert.deepEqual(said('a✓ b✗ c⏳'), { state: 'failed', text: 'b failed' })
  assert.deepEqual(said('a✓ b⏸ c⏳'), { state: 'manual', text: 'b waits for you' })
  assert.deepEqual(said('a✓ b⏳'), { state: 'running', text: '1 of 2 passed' })
  assert.deepEqual(said('a✓ b⊘'), { state: 'canceled', text: 'canceled' })
  assert.deepEqual(said('a✓ b✓'), { state: 'passed', text: 'all 2 passed' })
  assert.deepEqual(said(''), { state: 'pending', text: 'waiting for it to start' })
})
