import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeUrl, links, pieces } from './refs.ts'

const GH = { url: 'https://github.com/u/gad/pull/91', project: 'u/gad', forge: 'github' }
const GL = { url: 'https://gitlab.example.com/g/sub/gad/-/merge_requests/5', project: 'g/sub/gad', forge: 'gitlab' }

test('code opens on the forge at the commit it was read on, its line or lines marked', () => {
  assert.equal(codeUrl(GH, 'abc123', 'src/auth.ts', 42), 'https://github.com/u/gad/blob/abc123/src/auth.ts#L42')
  assert.equal(codeUrl(GH, 'abc123', './src/a b.ts', 3, 9), 'https://github.com/u/gad/blob/abc123/src/a%20b.ts#L3-L9')
  assert.equal(codeUrl(GL, 'h1', 'a.py', 7, 12), 'https://gitlab.example.com/g/sub/gad/-/blob/h1/a.py#L7-12')
  assert.equal(codeUrl(GH, 'abc', 'a.ts', 4, 4), 'https://github.com/u/gad/blob/abc/a.ts#L4')
  assert.equal(codeUrl(GH, undefined, 'a.ts', 1), null, 'no commit, no link')
  assert.equal(codeUrl(null, 'abc', 'a.ts', 1), null)
})

const toCode = (path: string, start: number, end?: number) => `code:${path}#${start}${end ? `-${end}` : ''}`

test('references, code spans, URLs and Markdown links become links; the rest stays text', () => {
  assert.deepEqual(pieces('Callers in src/api.ts:12-20 and `lib/db.py:7` skip the check, see [the docs](https://x.dev/a) or https://y.dev/b.', toCode), [
    { text: 'Callers in ' },
    { text: 'src/api.ts:12-20', url: 'code:src/api.ts#12-20', isCode: true },
    { text: ' and ' },
    { text: 'lib/db.py:7', url: 'code:lib/db.py#7', isCode: true },
    { text: ' skip the check, see ' },
    { text: 'the docs', url: 'https://x.dev/a' },
    { text: ' or ' },
    { text: 'https://y.dev/b', url: 'https://y.dev/b' },
    { text: '.' },
  ])
})

test('a URL is never read as a reference, nor is a time or a word with a colon', () => {
  assert.deepEqual(pieces('https://github.com/u/gad/blob/x/a.ts:3 at 12:30, note:3', toCode), [
    { text: 'https://github.com/u/gad/blob/x/a.ts:3', url: 'https://github.com/u/gad/blob/x/a.ts:3' },
    { text: ' at 12:30, note:3' },
  ])
})

test('a code span that is no reference stays code, and with no link to make a reference stays as written', () => {
  assert.deepEqual(pieces('Use `Car.Ferrari` in a.ts:3', () => null), [{ text: 'Use ' }, { text: 'Car.Ferrari', isCode: true }, { text: ' in a.ts:3' }])
  assert.deepEqual(pieces('`a.ts:3`', () => null), [{ text: 'a.ts:3', isCode: true }])
  assert.deepEqual(pieces('', toCode), [])
})

test('a toast links every URL, whatever its host, and leaves the punctuation after it as text', () => {
  assert.deepEqual(links('Opened https://github.com/u/gad/pull/9, https://gitlab.example.com/g/gad/-/merge_requests/5 (see https://acme.atlassian.net/browse/ENG-412).'), [
    { text: 'Opened ' },
    { text: 'https://github.com/u/gad/pull/9', url: 'https://github.com/u/gad/pull/9' },
    { text: ', ' },
    { text: 'https://gitlab.example.com/g/gad/-/merge_requests/5', url: 'https://gitlab.example.com/g/gad/-/merge_requests/5' },
    { text: ' (see ' },
    { text: 'https://acme.atlassian.net/browse/ENG-412', url: 'https://acme.atlassian.net/browse/ENG-412' },
    { text: ').' },
  ])
  assert.deepEqual(links('http://ci.local:8080/job/3'), [{ text: 'http://ci.local:8080/job/3', url: 'http://ci.local:8080/job/3' }])
})

test('a toast with no URL, or only code references, stays one piece of text', () => {
  assert.deepEqual(links('Sent to login-bug: see src/a.ts:3 and `x`'), [{ text: 'Sent to login-bug: see src/a.ts:3 and `x`' }])
  assert.deepEqual(links('ftp://x.dev/a and https:// alone'), [{ text: 'ftp://x.dev/a and https:// alone' }])
})

test('a long run of open brackets is read at once', () => {
  const started = performance.now()
  assert.equal(pieces('[:'.repeat(30_000), () => null).length, 1)
  assert.ok(performance.now() - started < 1000)
})
