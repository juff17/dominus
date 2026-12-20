import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isGitLab, prLabel, prRef, prWord, refWord, sameUrl } from './pr-label.ts'

test('GitLab merge requests are MRs with a ! ref, GitHub pull requests PRs with a # ref', () => {
  for (const forge of ['gl', 'gitlab']) {
    assert.equal(isGitLab(forge), true)
    assert.equal(prWord(forge), 'MR')
    assert.equal(prRef(forge, 12), '!12')
  }
  for (const forge of ['gh', 'github', undefined, '']) {
    assert.equal(isGitLab(forge), false)
    assert.equal(prWord(forge), 'PR')
    assert.equal(prRef(forge, '12'), '#12')
  }
})

test('a ref names its own kind: MR!n for a GitLab ref, PR!n for a GitHub one, anything else unchanged', () => {
  assert.equal(refWord('!9'), 'MR')
  assert.equal(refWord('#9'), 'PR')
  assert.equal(prLabel('!9'), 'MR!9')
  assert.equal(prLabel('#9'), 'PR!9')
  assert.equal(prLabel('main'), 'main')
  assert.equal(prLabel(''), '')
})

test('every spelling of one PR’s link gives one key, so a PR never gets a second babysitter', () => {
  assert.equal(sameUrl('HTTP://GitHub.com/o/r/pull/1/'), sameUrl('https://github.com/o/r/pull/1'), 'Compare PR links with sameUrl from core/pr-label.ts before starting a babysitter. Two babysitters on one PR push against each other.')
})
