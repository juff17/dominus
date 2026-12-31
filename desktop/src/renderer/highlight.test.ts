import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseHunks } from './diffrows.ts'
import { filesOf, langOf, linesOfHtml, startOf, tokensFor } from './highlight.ts'

test('langOf: the language from the name, the extension, then the shebang', () => {
  const cases: [string, string, string | null][] = [
    ['src/a.ts', '', 'typescript'],
    ['src/App.TSX', '', 'typescript'],
    ['a.jsx', '', 'javascript'],
    ['tool.py', '', 'python'],
    ['main.go', '', 'go'],
    ['lib.rs', '', 'rust'],
    ['Main.java', '', 'java'],
    ['x.rb', '', 'ruby'],
    ['install.sh', '', 'bash'],
    ['package.json', '', 'json'],
    ['ci.yml', '', 'yaml'],
    ['Cargo.toml', '', 'ini'],
    ['README.md', '', 'markdown'],
    ['index.html', '', 'xml'],
    ['app.css', '', 'css'],
    ['q.sql', '', 'sql'],
    ['Dockerfile', '', 'dockerfile'],
    ['deploy/Dockerfile.prod', '', 'dockerfile'],
    ['Gemfile', '', 'ruby'],
    ['Makefile', '', 'makefile'],
    ['bin/run', '#!/usr/bin/env bash', 'bash'],
    ['bin/run', '#!/bin/sh -e', 'bash'],
    ['bin/run', '#!/usr/bin/env -S python3.12 -u', 'python'],
    ['bin/run', '#!/usr/bin/env node', 'javascript'],
    ['notes.xyz', '#!/usr/bin/env bash', null],
    ['bin/run', 'no shebang', null],
    ['bin/run', '#!/usr/bin/env perl', null],
    ['LICENSE', '', null],
  ]
  for (const [path, first, want] of cases) assert.equal(langOf(path, first), want, `${path} ${first}`)
})

test('filesOf: the old and new files rebuilt from a whole-file diff', () => {
  const p = parseHunks('diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,4 +1,4 @@\n /*\n- old\n+ new\n */\n x\n')
  assert.deepEqual(filesOf(p), { old: '/*\n old\n*/\nx', new: '/*\n new\n*/\nx' })
  assert.deepEqual(filesOf(parseHunks('@@ -0,0 +1,2 @@\n+a\n+b\n')), { old: '', new: 'a\nb' })
})

test('linesOfHtml: spans open across a newline go on into the next line, innermost class first', () => {
  const html = '<span class="hljs-keyword">const</span> a = <span class="hljs-comment">/* one\ntwo &amp; <span class="hljs-doctag">@x</span>\nthree */</span> &lt;b&gt;\n\n'
  assert.deepEqual(linesOfHtml(html), [
    [
      ['const', 'hljs-keyword'],
      [' a = ', ''],
      ['/* one', 'hljs-comment'],
    ],
    [
      ['two & ', 'hljs-comment'],
      ['@x', 'hljs-doctag'],
    ],
    [
      ['three */', 'hljs-comment'],
      [' <b>', ''],
    ],
    [],
    [],
  ])
})

test("tokensFor: a line's tokens only when they spell its text", () => {
  const lines = linesOfHtml('<span class="hljs-string">"a"</span>\n')
  assert.deepEqual(tokensFor(lines, 1, '"a"'), [['"a"', 'hljs-string']])
  assert.deepEqual(tokensFor(lines, 2, ''), [])
  assert.equal(tokensFor(lines, 1, '"b"'), null)
  assert.equal(tokensFor(lines, 9, '"a"'), null)
  assert.equal(tokensFor(lines, null, '"a"'), null)
  assert.equal(tokensFor(undefined, 1, '"a"'), null)
})

test('a file named like something every object has is in no language', () => {
  for (const path of ['constructor', 'a.constructor', 'src/__proto__', 'x.toString']) assert.equal(langOf(path), null, path)
  assert.equal(langOf('run', '#!/bin/constructor'), null)
})

test('a diff that starts at an absurd line number is left uncolored, not filled up to it', () => {
  assert.deepEqual(filesOf(parseHunks('@@ -999999999 +1 @@\n a\n')), { old: '', new: '' })
})

test('startOf: only a long text has a start to color first, and it ends on a whole line', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`)
  assert.equal(startOf(lines.slice(0, 400).join('\n')), null)
  assert.equal(startOf(''), null)
  assert.equal(startOf(lines.join('\n')), lines.slice(0, 400).join('\n'))
})
