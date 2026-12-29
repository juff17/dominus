import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noTally } from '../../../../backend/services/monitors/tally.ts'
import { Tone } from '../states.ts'
import { arcsOf, statusOf, sumOf, tallyOfChecks, tallyOfPr, wheelOf } from './wheel-model.ts'

const t = (o: object) => ({ ...noTally(), ...o })

test('the wheel shows every state, with one job still easy to see among many', () => {
  const look = wheelOf(t({ passed: 199, failed: 1, job: 'e2e' }))
  assert.deepEqual([look?.text, look?.tip, look?.tone, look?.arcs.some(a => a.isLive)], ['199/200', '199 passed, 1 failed', Tone.Danger, false])
  const arcs = arcsOf(t({ passed: 199, failed: 1 }))
  assert.deepEqual(arcs.map(a => a.state), ['passed', 'failed'])
  assert.ok(arcs[1].to - arcs[1].from > 12 && arcs[1].to <= 360)
  assert.deepEqual(arcsOf(t({ passed: 3 })), [{ state: 'passed', from: 0, to: 360 }])
  assert.deepEqual(wheelOf(t({ passed: 1, running: 1 }))?.arcs.map(a => a.isLive), [false, true])
  assert.equal(wheelOf(t({ passed: 3 }))?.arcs[0].path, 'M10.000 1.500A8.5 8.5 0 0 1 10.000 18.500A8.5 8.5 0 0 1 10.000 1.500')
  assert.equal(wheelOf(noTally()), null)
})

test('a pipeline in words: what failed, what waits for you, what runs', () => {
  const said = (o: object, gate?: string) => statusOf(t(o), gate).text
  assert.equal(said({ passed: 2, failed: 1, running: 1, job: 'unit' }), 'unit failed')
  assert.equal(said({ failed: 3, job: 'unit' }), 'unit and 2 more failed')
  assert.equal(said({ manual: 1, job: 'deploy' }, 'staging'), 'staging waits for you')
  assert.equal(said({ manual: 2, job: 'eu' }), 'eu and 1 more wait for you')
  assert.deepEqual([said({ running: 1, job: 'e2e' }), said({ running: 2, job: 'e2e' })], ['e2e running', '2 jobs running'])
  assert.deepEqual([said({ passed: 4 }), said({ waiting: 2 }), said({ passed: 1, canceled: 1 }), said({})], ['All passed', 'queued', 'canceled', 'queued'])
})

test('a PR read before jobs were counted still gets a wheel from its totals', () => {
  const text = (o: object) => wheelOf(tallyOfPr({ state: 'passed', done: 2, total: 3, ...o }) ?? noTally())?.text
  assert.deepEqual([text({ done: 3 }), text({ state: 'failed', job: 'x' }), text({ state: 'running' }), text({ state: 'manual' })], ['3/3', '1/3', '2/3', '2/3'])
  assert.equal(tallyOfPr({ state: 'none' }), null)
  assert.equal(statusOf(tallyOfPr({ state: 'pending' })!).text, 'queued')
  assert.equal(tallyOfPr({ state: 'failed', tally: t({ passed: 9 }) })?.passed, 9)
})

test('a monitor’s checks, and several workflows of one commit, add up', () => {
  assert.deepEqual(tallyOfChecks([{ name: 'a', mark: '✓' }, { name: 'b', mark: '⏳' }, { name: 'c', mark: '' }]), t({ passed: 1, running: 1, waiting: 1, job: 'b' }))
  assert.deepEqual(sumOf([t({ passed: 2 }), t({ passed: 1, failed: 1, job: 'e2e' })]), t({ passed: 3, failed: 1, job: 'e2e' }))
})
