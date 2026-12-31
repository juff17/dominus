import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import { type AutoPr, unlisted } from './opened.ts'

test('an opened PR counts once, and not at all when a list has it already', () => {
  const pr = (number: number, url = pullUrl(number)): AutoPr => ({ forge: 'gh', host: 'github.com', repo: PROJECT, number, url, author: '', mine: true, createdAt: 1 })
  assert.deepEqual(unlisted([pr(77), pr(77), pr(78)], [pr(78, `${pullUrl(78)}/`)]).map(p => p.number), [77])
})
