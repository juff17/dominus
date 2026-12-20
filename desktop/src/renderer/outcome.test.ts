import assert from 'node:assert/strict'
import { test } from 'node:test'
import { outcomeOf } from './outcome.ts'

const problem = (status: number, type: string) => ({ status, body: { type, title: 'Why', status } })

test('a folder with no git repo is not applicable, not a failed read', () => {
  assert.equal(outcomeOf(problem(422, 'not-a-repo')), 'notApplicable')
})

test('Jira not being set up is not a failed read', () => {
  assert.equal(outcomeOf({ status: 422, body: { type: 'not-set-up', title: 'set up the Jira login' } }), 'notApplicable')
})

test('every other refusal is a failed read', () => {
  assert.equal(outcomeOf(problem(422, 'git-failed')), 'failed')
  assert.equal(outcomeOf(problem(422, 'no-main')), 'failed')
  assert.equal(outcomeOf(problem(404, 'not-found')), 'failed')
  assert.equal(outcomeOf(problem(500, 'internal')), 'failed')
  assert.equal(outcomeOf(problem(500, 'not-a-repo')), 'failed')
  assert.equal(outcomeOf({ status: 0, body: null }), 'failed')
  assert.equal(outcomeOf({ status: 502, body: 'Bad gateway' }), 'failed')
})

test('a 200 is read whatever its body holds', () => {
  assert.equal(outcomeOf({ status: 200, body: { type: 'not-a-repo' } }), 'ok')
  assert.equal(outcomeOf({ status: 200, body: null }), 'ok')
})
