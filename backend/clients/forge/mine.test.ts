import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gitlabPrNumber } from './mine.ts'

test('a GitLab pipeline’s MR number comes from its ref, and one too big to hold exactly is none', () => {
  assert.equal(gitlabPrNumber({ ref: 'refs/merge-requests/128/head' }), 128)
  for (const ref of ['main', 'refs/merge-requests/9007199254740993/head', `refs/merge-requests/${'9'.repeat(400)}/head`]) assert.equal(gitlabPrNumber({ ref }), 0, ref)
})
