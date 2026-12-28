import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { cpuMs } from '../../../tests/cpu.ts'
import { expandVars, folders, hits, near, pathOf } from '../lib/ts/guard-paths.ts'
import { type At, at } from '../lib/ts/guard-words.ts'

const HERE = at('/srv')
const FILES = ['/srv/box/api.token', '/srv/box/deep/settings.json', '/srv/box/f3', '/srv/box/f99', '/srv/box/.env']
const withVars = (vars: Record<string, string>): At => ({ path: '/srv', env: new Map(Object.entries(vars)) })

function judged(look: (word: string) => boolean, yes: string[], no: string[]): void {
  assert.deepEqual(yes.filter(w => !look(w)), [], 'missed')
  assert.deepEqual(no.filter(look), [], 'wrongly seen')
}

function folder(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'guard-paths-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'real'))
  writeFileSync(join(dir, 'real', 'key'), '')
  symlinkSync('real', join(dir, 'link'))
  return dir
}

test('variables are expanded from the command first, then the environment, with their defaults', t => {
  process.env.GUARD_PATHS_SET = 'outer'
  t.after(() => delete process.env.GUARD_PATHS_SET)
  const env = new Map([['A', 'x'], ['EMPTY', '']])
  for (const [word, want] of [
    ['$A/${A}', 'x/x'],
    ['$GUARD_PATHS_SET', 'outer'],
    ['$GUARD_PATHS_NONE/${GUARD_PATHS_NONE}', '$GUARD_PATHS_NONE/${GUARD_PATHS_NONE}'],
    ['${GUARD_PATHS_NONE:-d}${GUARD_PATHS_NONE-e}${GUARD_PATHS_NONE=f}', 'def'],
    ['${EMPTY:-d}', 'd'],
    ['[${EMPTY-d}]', '[]'],
    ['${A:-d}${A-d}', 'xx'],
    ['$UID', String(process.getuid?.())],
    ['$EUID', String(process.geteuid?.())],
  ] as const) {
    assert.equal(expandVars(word, env), want, word)
  }
})

test('the path in a word is what follows its option or assignment', () => {
  for (const [word, want] of [
    ['a/../b', '/srv/b'],
    ['--file=/a', '/a'],
    ['of=/a', '/a'],
    ['1x=/a', '/a'],
    ['A[1]=/a', '/a'],
    ['/a=b/c', '/a=b/c'],
    ['--file', '/srv/--file'],
    ['', null],
    ['a\nb', null],
    ['a\0b', null],
  ] as const) {
    assert.equal(pathOf(word, HERE), want, JSON.stringify(word))
  }
})

test('braces and sequences are spelled out, ends included and in either direction', () => {
  judged(
    w => hits(w, HERE, FILES),
    ['box/api.{x,token}', 'box/f{1..3}', 'box/f{3..1}', 'box/f{3..3}', 'box/{e..g}3', 'box/{g..e}3', 'box/{f..f}3', 'box/f{1..c}', 'box/f{a..3}', 'box/f{1..100}', 'box/{f,g}{98..99}'],
    ['box/api.{x,y}', 'box/f{1..2}', 'box/f{4..64}', 'box/f{1..64}x', 'box/{a..e}3'],
  )
  assert.equal(hits('box/f{1..c}', HERE, ['/srv/box/f99']), true, 'ends of two kinds stand for any name')
  assert.equal(hits('box/f{1..64}', HERE, ['/srv/box/f99']), false, '64 names are spelled out one by one')
  assert.equal(hits('box/f{1..65}', HERE, ['/srv/box/f99']), true, 'more than that stand for any name')
})

test('wildcards match as the shell does, and any depth for **', () => {
  judged(
    w => hits(w, HERE, FILES),
    ['box/api.*', '*/api.token', 'box/f?', 'box/f[!1]', 'box/f[^1]', 'box/f[[:digit:]]', 'box/f[[=3=]]', 'box/f[[.3.]]', '/**/api.token', '/srv/**/deep/settings.json', '/srv/**/**/api.token', '/srv/**', '/**/box/**/settings.json', 'box/.e*'],
    ['box/f[[:alpha:]]', 'box/deep', '/srv/**/none', '/**/none/**/settings.json', '/no*/no*/x'],
  )
  assert.equal(hits('box/*', HERE, ['/srv/box/.env']), false, 'a star never matches a hidden name')
  assert.equal(hits('box/?env', HERE, ['/srv/box/.env']), false)
})

test('a pattern of many ** is matched without trying each split again', () => {
  const file = `/${'a/'.repeat(40)}b`
  assert.ok(cpuMs(() => assert.equal(hits(`/${'**/a/'.repeat(12)}c`, HERE, [file]), false)) < 500)
})

test('a file reached through a link is seen, by its name or by a wildcard', t => {
  const dir = folder(t)
  judged(w => hits(w, at(dir), [join(dir, 'real', 'key')]), ['real/key', 'link/key', 'li*/key', 'link/k*'], ['link/other', 'li*/other', 'l*/n*/key'])
})

test('a path under an unknown variable is judged by its last names', () => {
  judged(w => hits(w, HERE, FILES), ['$NOPE_X/api.token', '$NOPE_X/deep/settings.json', '$NOPE_X/*/settings.json', '/a/$NOPE_X/deep/set*.json'], ['$NOPE_X/settings.json', '$NOPE_X/*', '$NOPE_X/*/*', '$NOPE_X/other/settings.json', '$NOPE_X/f3', '/deep/settings.json/$NOPE_X'])
})

test('text with spaces is one name, never a pattern', () => {
  assert.equal(hits('box/a* b', HERE, ['/srv/box/ab b']), false)
  assert.equal(hits('box/ab b', HERE, ['/srv/box/ab b']), true)
  assert.equal(near('my box', HERE, ['/srv/my box/f']), false)
})

test('a word of 4096 letters is still read as a pattern, and a longer one is not', () => {
  const padded = (end: string, length: number): string => '/'.repeat(length - end.length) + end
  assert.equal(hits(padded('srv/box/api.toke?', 4096), HERE, FILES), true)
  assert.equal(hits(padded('srv/box/api.toke?', 4097), HERE, FILES), false)
  assert.equal(near(padded('srv/box', 4096), HERE, FILES), true)
  assert.equal(near(padded('srv/box', 4097), HERE, FILES), false)
})

test('nothing is seen when there is nothing to protect', () => {
  assert.equal(hits('box/api.token', HERE, []), false)
})

test('the folders of a file count, but never one everybody shares', t => {
  assert.deepEqual([...folders(['/srv/box/f'], false)], ['/srv/box'])
  assert.deepEqual([...folders(['/srv/box/f'], true)].sort(), ['/srv', '/srv/box'])
  assert.deepEqual([...folders(['/tmp/f'], true)], [])
  const dir = folder(t)
  symlinkSync('/tmp', join(dir, 'shared'))
  assert.deepEqual([...folders([join(dir, 'shared', 'f')], false)], [])
})

test('a word is near a file when it names its folder, straight or through a link', t => {
  judged(w => near(w, HERE, FILES, false), ['box', 'box/', '/srv/box/deep/..', 'box/deep'], ['/srv', 'other', '$NOPE_X', 'box/*'])
  assert.equal(near('/srv', HERE, FILES), true, 'the folder above counts unless told otherwise')
  assert.equal(near('b*x', HERE, ['/srv/b*x/f']), false)
  const dir = folder(t)
  assert.equal(near('link', at(dir), [join(dir, 'real', 'key')]), true)
  assert.equal(near('link', at(dir), [join(dir, 'link', 'key')], false), true)
})

test('a variable set earlier in the command is used', () => {
  assert.equal(hits('$D/api.token', withVars({ D: '/srv/box' }), FILES), true)
  assert.equal(hits('$D/api.token', withVars({ D: '/srv/other' }), FILES), false)
})
