import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type AppSide, type BackendSide, meet } from './meeting.ts'

const app = (more: Partial<AppSide> = {}): AppSide => ({ build: '0.6.0', api: 2, inUse: '0.6.0', isCheckout: false, code: '', startedOn: '', hasReplaced: false, ...more })
const backend = (more: Partial<BackendSide> = {}): BackendSide => ({ build: '0.6.0', api: 2, code: '', ...more })

test('in an installed release, each pair of versions does one thing', () => {
  assert.equal(meet(app(), backend()), 'same')
  assert.equal(meet(app(), backend({ build: '0.5.0', api: 1, code: undefined })), 'replace', 'the older backend goes')
  assert.equal(meet(app({ hasReplaced: true }), backend({ build: '0.5.0', api: 1 })), 'differs', 'one try, then the user is asked')
  assert.equal(meet(app(), backend({ build: '0.7.0' })), 'newer')
  assert.equal(meet(app(), backend({ build: '0.7.0', api: 3 })), 'differs', 'the app is the one to restart')
  assert.equal(meet(app(), backend({ build: '0.10.0' })), 'newer', 'versions are compared as numbers')
  assert.equal(meet(app({ build: '' }), backend()), 'same')
  assert.equal(meet(app(), backend({ build: '' })), 'same', 'nothing to compare')
})

test('a backend whose version can’t be read isn’t known to be older, so it is never replaced', () => {
  for (const build of ['dev', '1.2', '../../evil']) assert.equal(meet(app(), backend({ build, api: 1 })), 'differs', build)
})

test('an app that isn’t the version in use never replaces the backend, so a rollback isn’t undone', () => {
  assert.equal(meet(app({ inUse: '0.5.0' }), backend({ build: '0.5.0', api: 1 })), 'differs')
  assert.equal(meet(app({ inUse: '' }), backend({ build: '0.5.0', api: 1 })), 'differs')
})

test('an update that switched the version but restarted nothing is offered to the app that still runs', () => {
  assert.equal(meet(app({ inUse: '0.7.0' }), backend()), 'newer')
  assert.equal(meet(app({ inUse: '0.7.0' }), backend({ build: '0.5.0' })), 'newer', 'the older app starts nothing')
})

test('in a checkout nothing restarts by itself: code that moved is offered, on either side', () => {
  const here = (more: Partial<AppSide> = {}) => app({ isCheckout: true, code: 'bbb', startedOn: 'bbb', ...more })
  assert.equal(meet(here(), backend({ code: 'bbb' })), 'same')
  assert.equal(meet(here({ startedOn: 'aaa' }), backend({ code: 'aaa' })), 'newCode')
  assert.equal(meet(here(), backend({ code: 'aaa' })), 'newCode', 'the app was opened again, the backend was not')
  assert.equal(meet(here({ startedOn: 'aaa' }), backend({ code: 'bbb' })), 'newCode')
  assert.equal(meet(here(), backend({ code: undefined })), 'newCode', 'a backend from before it said its commit')
  assert.equal(meet(here(), backend({ build: '0.5.0', code: 'aaa' })), 'newCode')
  assert.equal(meet(here(), backend({ build: '0.7.0', code: 'aaa' })), 'newer', 'a release was merged and only the backend started again')
  assert.equal(meet(here(), backend({ build: '0.7.0', api: 3, code: 'aaa' })), 'differs')
  assert.equal(meet(here({ inUse: '0.7.0', code: 'ccc' }), backend({ code: 'bbb' })), 'newCode', 'a release was merged and nothing started again')
  assert.equal(meet(here({ inUse: '0.7.0' }), backend({ code: 'bbb' })), 'same', 'its VERSION was edited by hand, and the code has not moved')
  assert.equal(meet(here({ code: '' }), backend({ code: 'aaa' })), 'same', 'a rebase is under way, or no branch is checked out')
  assert.equal(meet(here({ startedOn: '' }), backend({ code: 'bbb' })), 'newCode', 'the app was opened while no branch was checked out')
})
