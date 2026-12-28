import assert from 'node:assert/strict'
import { test } from 'node:test'

import { covers, MOST_RULES, problems, rulesFor, rulesIn, show } from './constraints.ts'

const doc = ['# Constraints', '', 'Intro.', '', '## Tokens', '', '- `backend/a.ts`, `install/walkthrough/`: never logged.', '- `backend/b.ts`: in step with `backend/a.ts`.', '', '## Desktop', '', '- `desktop/src/*.ts`: no native dialogs.'].join('\n')
const rules = rulesIn(doc)

test('each rule keeps its section, line and files', () => {
  assert.deepEqual(rules[0], { section: 'Tokens', line: 7, paths: ['backend/a.ts', 'install/walkthrough/'], text: 'never logged.' })
  assert.equal(rules.length, 3)
})

test('a rule covers its file, its folder or its pattern', () => {
  assert.ok(covers('backend/a.ts', 'backend/a.ts'))
  assert.ok(covers('install/walkthrough/', 'install/walkthrough/pages/x.ts'))
  assert.ok(covers('desktop/src/*.ts', 'desktop/src/main.ts'))
  assert.ok(!covers('backend/a.ts', 'backend/a.test.ts'))
})

test('only the rules for the files asked about are shown, under their section', () => {
  assert.deepEqual(show(rulesFor(rules, ['backend/b.ts', 'desktop/src/main.ts'])), ['Tokens', '- backend/b.ts: in step with `backend/a.ts`.', '\nDesktop', '- desktop/src/*.ts: no native dialogs.'])
})

test('a rule that names a missing file, in its list or its text, is reported', () => {
  assert.deepEqual(problems(rules, ['backend/b.ts', 'install/walkthrough/main.ts', 'desktop/src/x.ts'], () => ''), [
    'docs/constraints.md:7: backend/a.ts is gone. Name the file the rule covers now, or delete the rule if the code went with it.',
    'docs/constraints.md:8: backend/a.ts is gone. Name the file the rule covers now, or delete the rule if the code went with it.',
  ])
})

test('a rule with no files is reported', () => {
  assert.match(problems(rulesIn('- just words'), [], () => '')[0]!, /must start with the files it covers/)
})

test('a rule that names code its files no longer hold is reported, and one that names code they hold is not', () => {
  const named = rulesIn('- `backend/a.ts`: call `allowed()` first, never `forced`.')
  assert.deepEqual(problems(named, ['backend/a.ts', 'backend/b.ts'], path => (path === 'backend/a.ts' ? 'function allowed() {}' : 'const forced = 1')), [
    "docs/constraints.md:1: `forced` isn't in the files this rule names. If the code changed, check the rule still holds, then fix or delete it.",
  ])
})

test('one rule past the limit is reported', () => {
  const page = (n: number) => rulesIn(Array.from({ length: n }, () => '- `backend/a.ts`: keep it.').join('\n'))
  assert.deepEqual(problems(page(MOST_RULES), ['backend/a.ts'], () => ''), [])
  assert.match(problems(page(MOST_RULES + 1), ['backend/a.ts'], () => '')[0] ?? '', /at most 15\. Turn one into a test/)
})
