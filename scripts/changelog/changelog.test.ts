import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { SHAPE, fold, problems } from './changelog.ts'
import { changeFiles, changelogPath } from './files.ts'

const old = '# Changelog\n\nIntro.\n\n## [0.1.0] - 2026-12-13\n\n- First.\n'

const only = (text: string) => problems(old, new Map([['changelog.d/a.md', text]]))

test('this repo’s changes are grouped bullets in changelog.d/, one file per change', () => {
  const wrong = problems(readFileSync(changelogPath, 'utf8'), changeFiles())
  assert.ok(wrong.length === 0, `${wrong.join('\n')}\n\nEach file in changelog.d/: ${SHAPE}`)
})

test('fold merges every file’s groups, in a fixed order, in a new section above the last release', () => {
  const files = new Map([
    ['changelog.d/b.md', '### Internal\n- **Tests.** Faster.\n\n### New\n\n- **B one.** It\n  wraps.\n- **B two.** Yes.\n'],
    ['changelog.d/a.md', '### Fixed\n- **A fix.** Works.\n\n### New\n- **A.** Yes.\n'],
  ])
  assert.equal(
    fold(old, files, '0.2.0', '2026-12-20'),
    '# Changelog\n\nIntro.\n\n## [0.2.0] - 2026-12-20\n\n### New\n\n- **A.** Yes.\n- **B one.** It\n  wraps.\n- **B two.** Yes.\n\n### Fixed\n\n- **A fix.** Works.\n\n### Internal\n\n- **Tests.** Faster.\n\n## [0.1.0] - 2026-12-13\n\n- First.\n',
  )
})

test('fold starts the first section when there is no release yet', () => {
  assert.equal(fold('# Changelog\n', new Map([['changelog.d/a.md', '### New\n- **A.** Yes.\n']]), '0.1.0', '2026-12-13'), '# Changelog\n\n## [0.1.0] - 2026-12-13\n\n### New\n\n- **A.** Yes.\n')
})

test('fold refuses a release with no changes', () => {
  assert.throws(() => fold(old, new Map(), '0.2.0', '2026-12-20'), /is empty/)
})

test('a file needs a known group, with bullets under it', () => {
  assert.deepEqual(only('### New\n- **A.** Yes,\n  wrapped.\n\n- **B.** Yes.\n'), [])
  assert.match(only('- **A.** Yes.\n').join(), /has no group heading/)
  assert.match(only('### Changed\n- **A.** Yes.\n').join(), /isn't a group: use ### New, ### Improved, ### Fixed, ### Internal/)
  assert.match(only('## New\n- **A.** Yes.\n').join(), /isn't a group/)
  assert.match(only('### New\n- **A.** Yes.\n### New\n- **B.** Yes.\n').join(), /is there twice/)
  assert.match(only('### New\n').join(), /has no bullets/)
  assert.match(only('').join(), /it is empty/)
})

test('a bullet needs a bold lead that ends in a period, and stays short', () => {
  assert.match(only('### New\n- Plain words.\n').join(), /bold lead/)
  assert.match(only('### New\n- **No period** here.\n').join(), /bold lead/)
  assert.match(only('### New\n- **Lead alone.**\n').join(), /bold lead/)
  assert.match(only(`### New\n- **Long.** ${'x'.repeat(240)}\n`).join(), /over 240/)
  assert.match(only('### New\n- **A.** Yes.\nunindented\n').join(), /neither a "- " bullet/)
  assert.match(only('### New\n- **A.** Yes.\n  - **B.** Nested.\n').join(), /neither a "- " bullet/)
})

test('problems names an Unreleased section and files that are not Markdown', () => {
  const found = problems(`${old}\n## [Unreleased]\n`, new Map([['changelog.d/notes.txt', '### New\n- **A.** Yes.\n']]))
  assert.equal(found.length, 2)
  assert.match(found[0]!, /\[Unreleased\]/)
  assert.match(found[1]!, /^changelog\.d\/notes\.txt: /)
})
