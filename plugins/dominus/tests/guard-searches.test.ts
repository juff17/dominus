import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Lexer } from '../lib/ts/bash.ts'
import { actsOnFound, duLists, findLists, findReads, foundBy, onlyThese, searchReads, searched, under } from '../lib/ts/guard-searches.ts'
import { at } from '../lib/ts/guard-words.ts'

const FILES = ['/srv/box/key.pem']
const wordsOf = (command: string): string[] => new Lexer(command).run().at(-1)?.words ?? []
const flatOf = (command: string): ReturnType<Lexer['run']> => new Lexer(command).run()

test('a folder is above a file when the file’s path starts with it, whole names only', () => {
  for (const root of ['/srv', '/srv/', '/', '/srv/box/key.pem']) assert.equal(under(root, FILES), true, root)
  for (const root of ['/srv/bo', '/other', '', null, undefined]) assert.equal(under(root, FILES), false, String(root))
})

test('what grep and its like search, and whether they go into folders', () => {
  for (const [command, paths, recursive] of [
    ['grep x a b', ['a', 'b'], false],
    ['grep x -', ['-'], false],
    ['grep -n x a', ['a'], false],
    ['grep --color x a', ['a'], false],
    ['grep -r x d', ['d'], true],
    ['grep -nR x d', ['d'], true],
    ['grep --recursive x d', ['d'], true],
    ['grep --dereference-recursive x d', ['d'], true],
    ['grep --directories=recurse x d', ['d'], true],
    ['grep -d recurse x d', ['d'], true],
    ['grep -d skip x d', ['d'], false],
    ['grep -n recurse d', ['d'], false],
    ['grep -d', [], false],
    ['grep -A 3 x a', ['a'], false],
    ['grep -e x a', ['a'], false],
    ['grep -e x -n a', ['a'], false],
    ['grep --regexp=x a', ['a'], false],
    ['grep -f p a', ['a'], false],
    ['grep --file=p a', ['a'], false],
    ['grep --include=y x a', ['a'], false],
    ['grep x -- a -b', ['a', '-b'], false],
    ['rg x a', ['a'], true],
    ['rg -g y -r z x a', ['a'], true],
    ['ag x a', ['a'], true],
    ['ack x a', ['a'], true],
  ] as [string, string[], boolean][]) {
    assert.deepEqual(searched(wordsOf(command)), [paths, recursive], command)
  }
  assert.equal(searched(wordsOf('grep --directories recurse x d'))[1], true)
})

test('a recursive search reads the files under its folders, or under the working one', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'guard-searches-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  symlinkSync('/srv', join(dir, 'link'))
  const reads = (command: string, cwd = '/srv'): boolean => searchReads(wordsOf(command), at(cwd), FILES)
  for (const command of ['grep x box/key.pem', 'grep -r x', 'grep -r x box', 'grep -r x /nope /srv', 'rg x']) assert.equal(reads(command), true, command)
  for (const command of ['grep x', 'grep x box', 'grep -r x other']) assert.equal(reads(command), false, command)
  assert.equal(reads('grep -r x link', dir), true, 'through a link')
  assert.equal(searchReads(wordsOf('grep -r x link'), at(dir), [join(dir, 'link', 'f')]), true, 'by the link’s own path')
})

const finds = (command: string, cwd = '/'): boolean => findReads(wordsOf(command), at(cwd), FILES)

test('a find that could hand the file to its command is seen', () => {
  for (const command of [
    'find /srv',
    'find /srv/box/key.pem',
    'find -H /srv -name key.pem',
    'find -O3 /srv -name key.pem',
    'find -D tree /srv -name key.pem',
    'find /sr* -name key.pem',
    'find /srv/b?x -name key.pem',
    'find /srv/box/k* -name key.pem',
    'find /srv -exec a {} \\; -exec b {} \\;',
    "find /srv -name '*.pem'",
    "find /srv -iname 'KEY.*'",
    'find /srv/box -name box',
    'find /srv -name nope -name key.pem',
    "find /srv ! -name '*.pid'",
    'find /srv -not -name nope',
    'find /srv -name nope -o -size 1',
    "find /srv -path '*none*'",
    'find /srv -name nope -path x',
    'find /srv -fprint out -name nope',
    'find /srv -fls out -name nope',
    'find /srv -name',
    'find /srv -links 1 -type f',
    'find /srv -maxdepth 1',
    'find /srv -maxdepth 2 -type f',
    'find /srv -maxdepth 1 -type d',
    'find /srv -maxdepth 1 -not -type f',
    'find /srv -maxdepth 1 ! -type f',
    'find /srv -maxdepth 1 -type f -exec cat {}/box/key.pem \\;',
    'find /srv -maxdepth 1 -type f -o -type d',
    'find /srv -maxdepth 1 -type f -or -type d',
    'find /srv -maxdepth 1 -type f , -type d',
    'find /srv -maxdepth 1 -type f -nogroup -o -ls',
    'find /srv -maxdepth 1 -type f -exec cat {} + -o -ls',
    'find /srv -maxdepth 1 -type f -execdir cat {} + -o -ls',
    "find /srv -maxdepth 1 -type f ')' '('",
    'find /srv -maxdepth 1 -exec cat {} + -type f',
  ])
    assert.equal(finds(command), true, command)
  for (const command of ['find', 'find -H', "find '(' -name key.pem ')'", 'find ! -name x', 'find -name key.pem']) assert.equal(finds(command, '/srv'), true, command)
})

test('a find that can’t reach the file, by its name, depth or folder, goes through', () => {
  for (const command of [
    'find /other',
    'find /srv/zz* -name key.pem',
    'find -H /other',
    'find /srv -name nope',
    'find /srv -name nope ! -name x',
    'find /srv -name nope -fprint out',
    'find /srv -maxdepth 1 -name key.pem',
    'find /srv -maxdepth 1 -type f',
    'find /srv -maxdepth 1 -type f -newermt -o',
    'find /srv -maxdepth 1 -type f -user -o',
    'find /srv -maxdepth 1 -type f -exec echo a + -o {} \\;',
    'find /srv -maxdepth 1 -type f -exec echo + {} -o \\;',
    'find /srv -maxdepth 1 -type f -ok echo {} + -o \\;',
  ])
    assert.equal(finds(command), false, command)
  assert.equal(finds('find ! -name x', '/other'), false)
})

test('the list of files find and du are told to read from is named', () => {
  assert.deepEqual(findLists(wordsOf('find -files0-from a -name b')), ['a'])
  assert.deepEqual(findLists(wordsOf('find . -files0-from')), [])
  for (const [command, want] of [
    ['du --files0-from=a b', ['a']],
    ['du --files0-from a b', ['a']],
    ['du --fi a', ['a']],
    ['du --files0-from', []],
    ['du --exclude-from=a', ['a']],
    ['du --exclude-f a', ['a']],
    ['du --exclude=a b', []],
    ['du --max-depth 1 a', []],
    ['du -X a b', ['a']],
    ['du -Xa b', ['a']],
    ['du -shX a', ['a']],
    ['du -B X -X a', ['a']],
    ['du -d1X a', []],
    ['du -X', ['']],
    ['du -sh dirX a', []],
    ['du -- -X a', []],
  ] as [string, string[]][]) {
    assert.deepEqual(duLists(wordsOf(command)), want, command)
  }
})

const by = (command: string): string[] | null => {
  const found = foundBy(wordsOf(command.split('|')[0] ?? ''), flatOf(command))
  return found && [...found]
}

test('the programs that get what find finds are named', () => {
  for (const [command, want] of [
    ['find . -exec /bin/cat {} +', ['cat']],
    ['find . -exec ls {} + -okdir rm {} ;', ['ls', 'rm']],
    ['find . -delete -fprint a -fls b -print', ['-delete', '-fprint', '-fls']],
    ['find . | xargs -0 cat', ['cat']],
    ['find . | A=1 xargs cat', ['cat']],
    ['find . | grep xargs', []],
    ['find . | xargs', null],
    ['find . -exec', null],
  ] as [string, string[] | null][]) {
    assert.deepEqual(by(command), want, command)
  }
})

test('find acts on what it finds only through an action or xargs', () => {
  const acts = (command: string): boolean => actsOnFound(wordsOf(command.split('|')[0] ?? ''), flatOf(command))
  for (const command of ['find . -exec x ;', 'find . -delete', 'find . -fprint a', 'find . -fls a', 'find . | xargs x', 'find . | A=1 xargs x']) assert.equal(acts(command), true, command)
  for (const command of ['find . -name a', 'find . -print', 'find . | wc']) assert.equal(acts(command), false, command)
})

test('only programs on the list pass, and no program at all does not', () => {
  const allowed = new Set(['ls', 'stat'])
  assert.equal(onlyThese(new Set(['ls', 'stat']), allowed), true)
  assert.equal(onlyThese(new Set(['ls', 'cat']), allowed), false)
  assert.equal(onlyThese(new Set(), allowed), false)
  assert.equal(onlyThese(null, allowed), false)
})
