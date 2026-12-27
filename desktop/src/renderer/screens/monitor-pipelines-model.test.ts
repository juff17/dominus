import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pipelinesOf } from './monitor-pipelines-model.ts'
import { pullUrl } from '../../../../tests/fixtures/names.ts'

const URL = pullUrl(91)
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
  const line = `[watch] attached https://github.com/jd/gizmo/actions/runs/5 "tests" on main at ${C}, pending, until it finishes, polling every 30s | lint ⏳ · unit`
  assert.deepEqual(seen(line, '[stage] lint passed | lint ✓ · unit ⏳'), [['tests on main', C, 2, 'lint✓ unit⏳']])
})

test('with only a last event, or the first ones gone, what it says is still shown', () => {
  const last = { at: 7, tag: 'stage', line: `[stage] lint passed for ${A} | lint ✓ · unit ⏳` }
  assert.deepEqual(pipelinesOf([], last).map(p => [p.name, p.sha, p.at]), [['PR checks', A, 7]])
  assert.deepEqual(pipelinesOf([], { at: 1, tag: 'comment', line: '[comment] @jo: "a | b ✓"' }), [])
  assert.deepEqual(pipelinesOf([], null), [])
})
