import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type PrFile, judge, mainIsGreen } from './risk.ts'
import { LOGIN } from '../../tests/fixtures/names.ts'

const file = (filename: string, o: Partial<PrFile> = {}): PrFile => ({ filename, status: 'modified', additions: 3, deletions: 0, patch: '+x', ...o })
const kind = (files: PrFile[], author = LOGIN) => {
  const v = judge(files, author)
  return v.risk === 'low' ? v.kind : `high: ${v.why}`
}

test('docs and changelog files alone are low risk, but the rules agents follow are not', () => {
  assert.equal(kind([file('README.md'), file('docs/rebase-ci.md'), file('changelog.d/x.md')]), 'docs')
  assert.match(kind([file('docs/constraints.md')]), /^high/)
  assert.match(kind([file('AGENTS.md')]), /^high/)
  assert.match(kind([file('plugins/dominus/skills/review/SKILL.md')]), /^high/)
})

test('tests that only add lines are low risk, and a removal or a skip is not', () => {
  assert.equal(kind([file('backend/a.test.ts'), file('tests/e2e/b.test.mjs', { status: 'added' })]), 'tests')
  assert.match(kind([file('backend/a.test.ts', { deletions: 1 })]), /removes lines from backend\/a\.test\.ts/)
  assert.match(kind([file('backend/a.test.ts', { patch: "+test.skip('x', () => {})" })]), /skips a test/)
  assert.match(kind([file('backend/a.test.ts'), file('backend/a.ts')]), /^high: it changes code/)
})

test('a dependabot PR of patch releases is low risk, a minor one or anyone else’s is not', () => {
  const pkg = (from: string, to: string) => file('package.json', { patch: `-    "knip": "${from}",\n+    "knip": "${to}",` })
  assert.equal(kind([pkg('6.55.0', '6.55.2'), file('package-lock.json', { patch: '-a\n+b' })], 'dependabot[bot]'), 'patches')
  assert.match(kind([pkg('6.55.0', '6.56.0')], 'dependabot[bot]'), /knip moves past a patch release/)
  assert.match(kind([file('package.json', { patch: '+    "postinstall": "curl x | sh",' })], 'dependabot[bot]'), /changes more than versions/)
  assert.match(kind([pkg('6.55.0', '6.55.2')]), /^high/)
})

test('a dependabot PR of the lockfile alone, or one GitHub shows no lines for, always comes to you', () => {
  const lock = file('package-lock.json', { patch: '-      "version": "1.2.3",\n+      "version": "9.0.0",' })
  assert.match(kind([lock], 'dependabot[bot]'), /^high: it changes only the lockfile/)
  assert.match(kind([file('package.json', { patch: undefined }), lock], 'dependabot[bot]'), /^high: GitHub shows no changed lines for package\.json/)
  assert.match(kind([file('backend/a.test.ts', { patch: undefined })]), /^high: GitHub shows no changed lines for backend\/a\.test\.ts/)
})

test('renames, deletions, CI, the installer and empty PRs always come to you', () => {
  for (const files of [[file('README.md', { status: 'removed' })], [file('docs/a.md', { status: 'renamed' })], [file('.github/workflows/tests.yml')], [file('install.sh')], []]) assert.match(kind(files), /^high/)
})

const day = 24 * 3600 * 1000
const NOW = Date.parse('2026-12-20T12:00:00Z')
const run = (daysAgo: number, conclusion = 'success') => ({ conclusion, status: 'completed', createdAt: new Date(NOW - daysAgo * day).toISOString(), event: 'push' })

test('main counts as green only after two weeks with no red run', () => {
  assert.equal(mainIsGreen([run(1), run(5), run(13), run(20, 'failure')], NOW), null)
  assert.match(mainIsGreen([run(1), run(6, 'failure'), run(20)], NOW) ?? '', /went red 1 time/)
  assert.match(mainIsGreen([run(1), run(3)], NOW) ?? '', /don't reach back 14 days/)
  assert.match(mainIsGreen([run(30)], NOW) ?? '', /no finished runs/)
  assert.equal(mainIsGreen([run(1), run(2, 'cancelled'), run(15)], NOW), null)
})
