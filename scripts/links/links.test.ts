import assert from 'node:assert/strict'
import { test } from 'node:test'

import { brokenLinks, isLocal, linksIn, resolveTarget } from './links.ts'

test('linksIn finds inline and reference links with their line', () => {
  const text = ['See [docs](docs/a.md) and [b](<b c.md> "title").', '', '[ref]: ./img/x.png'].join('\n')
  assert.deepEqual(linksIn(text), [
    { line: 1, target: 'docs/a.md' },
    { line: 1, target: 'b c.md' },
    { line: 3, target: './img/x.png' },
  ])
})

test('links inside code are not links', () => {
  const text = ['`[a](nope.md)`', '```', '[b](nope.md)', '```', '[c](yes.md)'].join('\n')
  assert.deepEqual(
    linksIn(text).map(l => l.target),
    ['yes.md'],
  )
})

test('web links, mail and in-page anchors are not checked', () => {
  assert.equal(isLocal('https://example.com'), false)
  assert.equal(isLocal('mailto:a@b.c'), false)
  assert.equal(isLocal('#setup'), false)
  assert.equal(isLocal('//cdn.example.com/x'), false)
  assert.equal(isLocal('docs/a.md#part'), true)
})

test('targets resolve from the file, or from the root with a slash', () => {
  assert.equal(resolveTarget('docs/api/README.md', '../constraints.md#x'), 'docs/constraints.md')
  assert.equal(resolveTarget('docs/api/README.md', '/backend/core/log.ts'), 'backend/core/log.ts')
  assert.equal(resolveTarget('README.md', 'my%20file.md'), 'my file.md')
  assert.equal(resolveTarget('README.md', 'docs/'), 'docs')
})

test('brokenLinks reports missing targets and ones outside the repo', () => {
  const files = new Map([
    ['README.md', '[ok](docs/a.md) [gone](docs/b.md) [web](https://x.y) [out](../elsewhere.md)'],
    ['notes.txt', '[gone](nope.md)'],
  ])
  const have = new Set(['docs/a.md'])
  assert.deepEqual(brokenLinks(files, p => have.has(p)), ['README.md:1: docs/b.md points at nothing', 'README.md:1: ../elsewhere.md points at nothing'])
})
