import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { fnmatchcase, iglob } from '../lib/ts/fnmatch.ts'

function matches(pattern: string, yes: string[], no: string[]): void {
  assert.deepEqual(yes.filter(name => !fnmatchcase(name, pattern)), [], `${pattern} misses these`)
  assert.deepEqual(no.filter(name => fnmatchcase(name, pattern)), [], `${pattern} wrongly takes these`)
}

test('stars and question marks', () => {
  matches('', [''], ['a'])
  matches('*', ['', 'abc'], [])
  matches('a*', ['a', 'abc'], ['ba'])
  matches('*a*b', ['ab', 'xaxbxb'], ['ba', 'abx'])
  matches('a?c', ['abc', 'aéc'], ['ac', 'abbc'])
})

test('a bracket class holds single letters and ranges', () => {
  matches('[abc]', ['a', 'c'], ['d', '', 'ab'])
  matches('[a]', ['a'], ['b', '!'])
  matches('[a-c]', ['a', 'b', 'c'], ['d', '-'])
  matches('[a-cx-z]', ['b', 'y'], ['d', '-'])
  matches('[b-b]', ['b'], ['a', 'c', '-'])
  matches('[a-c-e]', ['a', 'c', '-', 'e'], ['d'])
  matches('[xa-c]', ['x', 'b'], ['y'])
})

test('a dash or a closing bracket at the edge of a class is a plain letter', () => {
  matches('[-a]', ['-', 'a'], ['b'])
  matches('[a-]', ['-', 'a'], ['b'])
  matches('[]a]', [']', 'a'], ['b'])
  matches('[!]a]', ['b'], [']', 'a'])
  matches('[!-a]', ['b'], ['-', 'a'])
})

test('a class can be negated', () => {
  matches('[!a-c]', ['d', '!'], ['b'])
  matches('[!ab]', ['c'], ['a', 'b'])
  matches('[a!]', ['a', '!'], ['b'])
})

test('a range written backwards is empty, and the rest of its class still counts', () => {
  matches('[c-a]', [], ['a', 'b', 'c', '-'])
  matches('a[c-a]', [], ['a', 'ab'])
  matches('[!c-a]', ['a', 'c', '!'], [''])
  matches('[c-ax]', ['x'], ['a', 'b', 'c'])
  matches('[xc-a]', ['x'], ['a', 'b', 'c'])
})

test('a bracket that never closes is a plain letter', () => {
  matches('[a', ['[a'], ['a', ''])
  matches('a[', ['a['], ['a'])
  matches('[!]', ['[!]'], ['a'])
})

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'glob-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['sub', 'other']) mkdirSync(join(dir, name))
  for (const name of ['a.txt', 'b.txt', '.hidden', 'sub/a.txt', 'other/c.md']) writeFileSync(join(dir, name), '')
  symlinkSync('sub', join(dir, 'link'))
  symlinkSync('a.txt', join(dir, 'file-link'))
  return dir
}

test('iglob finds what the shell would find on disk', t => {
  const dir = folder(t)
  const found = (pattern: string, dironly?: boolean): string[] => [...iglob(`${dir}/${pattern}`, dironly)].map(p => p.slice(dir.length + 1)).sort()
  assert.deepEqual(found('*.txt'), ['a.txt', 'b.txt'])
  assert.deepEqual(found('*'), ['a.txt', 'b.txt', 'file-link', 'link', 'other', 'sub'])
  assert.deepEqual(found('.*'), ['.hidden'])
  assert.deepEqual(found('*', true), ['link', 'other', 'sub'])
  assert.deepEqual(found('*/a.txt'), ['link/a.txt', 'sub/a.txt'])
  assert.deepEqual(found('*/*'), ['link/a.txt', 'other/c.md', 'sub/a.txt'])
  assert.deepEqual(found('*/'), ['link/', 'other/', 'sub/'])
  assert.deepEqual(found('[a]*/c.md'), [])
  assert.deepEqual(found('missing/*'), [])
  assert.deepEqual(found('a.txt/*'), [])
})

test('iglob gives a path without wildcards back when it is there', t => {
  const dir = folder(t)
  for (const [path, there] of [['a.txt', true], ['none', false], ['sub/', true], ['a.txt/', false]] as const) assert.deepEqual([...iglob(`${dir}/${path}`)], there ? [`${dir}/${path}`] : [], path)
})

test('iglob reads the working folder for a pattern without one', t => {
  const dir = folder(t)
  const back = process.cwd()
  process.chdir(dir)
  try {
    assert.deepEqual([...iglob('*.txt')].sort(), ['a.txt', 'b.txt'])
    assert.deepEqual([...iglob('*', true)].sort(), ['link', 'other', 'sub'])
    assert.deepEqual([...iglob('s*/a.txt')], ['sub/a.txt'])
  } finally {
    process.chdir(back)
  }
})
