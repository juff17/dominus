import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { fold, problems } from './changelog.ts'
import { changeFiles, changelogPath } from './files.ts'

const old = '# Changelog\n\nIntro.\n\n## [0.1.0] - 2026-12-13\n\n- First.\n'

test('this repo’s changes are files in changelog.d/, so PRs never conflict in CHANGELOG.md', () => {
  assert.deepEqual(problems(readFileSync(changelogPath, 'utf8'), changeFiles()), [])
})

test('fold puts every file’s bullets, in name order, in a new section above the last release', () => {
  const files = new Map([
    ['changelog.d/b.md', '- B one\n  wrapped.\n- B two.\n'],
    ['changelog.d/a.md', '- A.\n'],
  ])
  assert.equal(
    fold(old, files, '0.2.0', '2026-12-20'),
    '# Changelog\n\nIntro.\n\n## [0.2.0] - 2026-12-20\n\n- A.\n- B one\n  wrapped.\n- B two.\n\n## [0.1.0] - 2026-12-13\n\n- First.\n',
  )
})

test('fold starts the first section when there is no release yet', () => {
  assert.equal(fold('# Changelog\n', new Map([['changelog.d/a.md', '- A.\n']]), '0.1.0', '2026-12-13'), '# Changelog\n\n## [0.1.0] - 2026-12-13\n\n- A.\n')
})

test('fold refuses a release with no changes', () => {
  assert.throws(() => fold(old, new Map(), '0.2.0', '2026-12-20'), /is empty/)
})

test('problems names an Unreleased section and files that are not bullets', () => {
  const files = new Map([
    ['changelog.d/fine.md', '- A.\n  More.\n\n- B.\n'],
    ['changelog.d/heading.md', '## Fixed\n\n- A.\n'],
    ['changelog.d/unindented.md', '- A.\nMore.\n'],
    ['changelog.d/empty.md', ''],
    ['changelog.d/notes.txt', '- A.\n'],
  ])
  const found = problems(`${old}\n## [Unreleased]\n`, files)
  assert.equal(found.length, 5)
  assert.match(found[0]!, /\[Unreleased\]/)
  assert.deepEqual(
    found.slice(1).map(line => line.split(':')[0]),
    ['changelog.d/heading.md', 'changelog.d/unindented.md', 'changelog.d/empty.md', 'changelog.d/notes.txt'],
  )
})
