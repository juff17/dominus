import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dictOr, fedWords, feedsXargs, isOption, runsFrom, truthy, unwrap } from '../lib/ts/guard-words.ts'

test('what a wrapper runs is found behind its options and assignments', () => {
  for (const [words, want] of [
    [['cat', 'x'], ['cat', 'x']],
    [['if', '!', 'A=1', 'cat'], ['cat']],
    [['time', '-f', '%e', 'cat'], ['cat']],
    [['nohup', 'nice', '-n', '5', 'cat', '-n'], ['cat', '-n']],
    [['sudo', '-n', '-u', 'root', 'cat'], ['cat']],
    [['sudo', '-u'], []],
    [['timeout', '5', 'cat'], ['cat']],
    [['timeout', '-s', 'KILL', '5', 'cat'], ['cat']],
    [['env', '-i', 'A=1', 'cat'], ['cat']],
    [['env', '--', 'cat', '--'], ['cat', '--']],
    [['env', '-i', '--', '-x'], ['-x']],
    [['env', '-S', 'cat -n x', 'y'], ['cat', '-n', 'x', 'y']],
    [['env', '--split-string', 'cat x', 'y'], ['cat', 'x', 'y']],
    [['env', '--split-string=cat x', 'y'], ['cat', 'x', 'y']],
    [['env', '-S', "cat 'x"], []],
    [['env', '-S'], []],
    [['nice', '-S', 'cat', 'x'], ['cat', 'x']],
    [['xargs', '-0', '-n', '1', 'cat'], ['cat']],
  ] as [string[], string[]][]) {
    assert.deepEqual(unwrap(words), want, words.join(' '))
  }
})

test('only the words before the program say that xargs feeds it', () => {
  assert.equal(feedsXargs(['nice', 'xargs', 'cat']), true)
  assert.equal(feedsXargs(['cat', 'xargs']), false)
})

test('text fed to xargs is split like a shell would, or at spaces when its quotes never close', () => {
  assert.deepEqual(fedWords(["a 'b c'", 'd']), ['a', 'b c', 'd'])
  assert.deepEqual(fedWords(["a 'b c"]), ['a', "'b", 'c'])
})

test('a shell, a Python or an eval is found wherever a command names it', () => {
  for (const [words, want] of [
    [['flock', '/tmp/l', 'bash', '-c'], 2],
    [['uv', 'python3.12', 'x.py'], 1],
    [['x', 'eval', 'ls'], 1],
    [['bash', 'x'], null],
    [['x', 'y'], null],
  ] as [string[], number | null][]) {
    assert.equal(runsFrom(words), want, words.join(' '))
  }
})

test('an option has a sign and a letter', () => {
  assert.deepEqual(['-c', '+x', '--long', '-', '+', 'c', ''].map(isOption), [true, true, true, false, false, false, false])
})

test('empty values count as missing, as they do in Python', () => {
  for (const empty of [null, undefined, false, 0, '', [], {}]) assert.equal(truthy(empty), false, JSON.stringify(empty))
  for (const full of [true, 1, 'x', [0], { a: 1 }]) assert.equal(truthy(full), true, JSON.stringify(full))
  assert.deepEqual(dictOr(undefined), {})
  assert.deepEqual(dictOr({ a: 1 }), { a: 1 })
  assert.throws(() => dictOr('text'), TypeError)
})
