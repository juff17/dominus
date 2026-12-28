import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LexError, Lexer, ShlexError, shlexSplit } from '../lib/ts/bash.ts'

const words = (text: string): string[][] => new Lexer(text).run().map(c => c.words)
const targets = (text: string): string[][] => new Lexer(text).run().map(c => c.targets)
const stdin = (text: string): string[][] => new Lexer(text).run().map(c => c.stdin)

function eachReads(cases: [string, string[][]][], read: (text: string) => string[][]): void {
  for (const [text, want] of cases) assert.deepEqual(read(text), want, text)
}

function refuses(text: string, message: string, at?: number): void {
  assert.throws(() => new Lexer(text).run(), (e: unknown) => e instanceof LexError && e.message === message && (at === undefined || e.at === at), text)
}

test('words are split and unquoted as bash does it', () => {
  eachReads(
    [
      ['ls ', [['ls']]],
      ['a\\\nb c', [['ab', 'c']]],
      ['a\\ b c', [['a b', 'c']]],
      ["$'a\\'b' c", [["a'b", 'c']]],
      ["'a b'c ''", [['a bc', '']]],
      ['"a\\"b" "\\$x" "\\n" "\\\\"', [['a"b', '$x', '\\n', '\\']]],
      ['a${b c}d', [['a${b c}d']]],
      ['ls # cat x\npwd', [['ls'], ['pwd']]],
      ['a#b # c', [['a#b']]],
    ],
    words,
  )
})

test('every operator ends a command, and brackets hold commands of their own', () => {
  eachReads(
    [
      ['a;b', [['a'], ['b']]],
      ['a&b|c', [['a'], ['b'], ['c']]],
      ['a && b || c |& d ;; e', [['a'], ['b'], ['c'], ['d'], ['e']]],
      ['(a; b) c', [['a'], ['b'], ['c']]],
      ['a(b', [['a'], ['b']]],
      ['((a); b)', [['a'], ['b']]],
      ["((echo ')'); b)", [['echo', ')'], ['b']]],
      ['((echo ")"); b)', [['echo', ')'], ['b']]],
      ["((echo '))'); b)", [['echo', '))'], ['b']]],
    ],
    words,
  )
})

test('a command inside a substitution is read as well as the one around it', () => {
  eachReads(
    [
      ['echo $(ls) b', [['ls'], ['echo', '$(ls)', 'b']]],
      ['echo `pwd` b', [['pwd'], ['echo', '`pwd`', 'b']]],
      ['echo `a \\`b\\`` c', [['b'], ['a', '`b`'], ['echo', '`a \\`b\\``', 'c']]],
      ['echo $( (a); (b) ) c', [['a'], ['b'], ['echo', '$( (a); (b) )', 'c']]],
      ['echo "x $(ls) `pwd` $((1+2))" b', [['ls'], ['pwd'], ['echo', 'x $(ls) `pwd` $((1+2))', 'b']]],
      ['diff <(sort a) >(tee b) c', [['sort', 'a'], ['tee', 'b'], ['diff', '<(sort a)', '>(tee b)', 'c']]],
      ['echo ${x:-$(ls)} b', [['ls'], ['echo', '${x:-$(ls)}', 'b']]],
    ],
    words,
  )
})

test('arithmetic is one word with no commands but those substituted in it', () => {
  eachReads(
    [
      ['echo $((1+2)) b', [['echo', '$((1+2))', 'b']]],
      ['echo $(((1+2)*3)) b', [['echo', '$(((1+2)*3))', 'b']]],
      ['echo $((1+$((2+3)))) b', [['echo', '$((1+$((2+3))))', 'b']]],
      ['echo $((1+$(id) )) b', [['id'], ['echo', '$((1+$(id) ))', 'b']]],
      ['echo $((1+`id`)) b', [['id'], ['echo', '$((1+`id`))', 'b']]],
      ['((i<2)); ls', [['ls']]],
      ['((i<2)) && ls', [['ls']]],
    ],
    words,
  )
  assert.deepEqual(targets('((i<2)); ls'), [[]])
})

test('a file written or read by a redirect is a target, and its number is not a word', () => {
  for (const [text, word, target] of [
    ['a>b', ['a'], ['b']],
    ['a 2>b', ['a'], ['b']],
    ['a <b >>c >|d <>e', ['a'], ['b', 'c', 'd', 'e']],
    ['a &>b', ['a'], ['b']],
    ['a&>b c', ['a', 'c'], ['b']],
    ['a &>>b c', ['a', 'c'], ['b']],
    ['a 2>&1', ['a'], ['1']],
    ['>b', [], ['b']],
    ['a "2">b', ['a', '2'], ['b']],
    ["a '2'>b", ['a', '2'], ['b']],
    ["a $'2'>b", ['a', '2'], ['b']],
    ['a \\2>b', ['a', '2'], ['b']],
    ["'a' 2>b", ['a'], ['b']],
    ['a x2>b', ['a', 'x2'], ['b']],
  ] as const) {
    assert.deepEqual([words(text), targets(text)], [[word], [target]], text)
  }
})

test('an extended glob becomes the names or the star that stand for it, unless it is quoted', () => {
  for (const [glob, want] of [['x@(b|c)d', 'x{b,c,}d'], ['x?(b)d', 'x{b,}d'], ['x(b|c)d', 'x{b,c,}d'], ['x+(b|c)d', 'x*d'], ['x!(b)d', 'x*d'], ['x*(b)d', 'x*d'], ['@(b|c)', '{b,c,}']] as const) assert.deepEqual(words(glob), [[want]], glob)
  assert.deepEqual(targets('a 2>x(b|c)'), [['x{b,c,}']])
  assert.deepEqual(words('"x"(b)'), [['x'], ['b']])
})

test('a here-string and a here-document feed the command they follow', () => {
  eachReads(
    [
      ['cat <<<word', [['word']]],
      ['<<<word', [['word']]],
      ['cat <<E\na\nb\nE\nls', [['a\nb'], []]],
      ['cat <<E\n\tE\nE', [['\tE']]],
      ['cat <<-E\n\ta\n\t\tb\n\tE\nls', [['a\nb'], []]],
      ['cat <<A <<B\n1\nA\n2\nB', [['1', '2']]],
      ["cat <<'E'\n\\$x $(ls)\nE", [['\\$x $(ls)']]],
      ['cat <<E\nno end', [['no end']]],
    ],
    stdin,
  )
  assert.deepEqual(words('cat <<E\na\nE\nls'), [['cat'], ['ls']])
})

test('an unquoted here-document runs what is substituted in it, and a quoted one does not', () => {
  for (const delimiter of ["'E'", '"E"', '\\E', "$'E'"]) assert.deepEqual(words(`cat <<${delimiter}\n$(ls)\nE`), [['cat']], delimiter)
  assert.deepEqual(words("'cat' <<E\n$(ls)\nE"), [['cat'], ['ls']])
  assert.deepEqual(stdin('cat <<E\n\\$x\nE'), [['$x']])
})

test('text that never closes is refused, with the place it opened', () => {
  refuses("ab 'c", "unclosed '", 3)
  refuses("ab $'c", "unclosed $'", 3)
  refuses("ab $'c\\", "unclosed $'", 3)
  refuses('ab "c', 'unclosed "', 3)
  refuses('ab ${c', 'unclosed }', 4)
  refuses('ab $(c', 'unclosed $(', 3)
  refuses('ab $((c', 'unclosed $((', 4)
  refuses('ab `c', 'unclosed `', 3)
  refuses('ab `c\\', 'unclosed `', 3)
  refuses('((c', 'unclosed $((')
  refuses("((c 'd", 'unclosed $((')
})

test('40 levels of nesting are read and 41 refused, however they are nested', () => {
  const nest = (n: number, inner: string, open = '$(', close = ')'): string => `echo ${open.repeat(n)}${inner}${close.repeat(n)}`
  assert.equal(words(nest(40, 'a')).length, 41)
  refuses(nest(41, 'a'), 'nested too deep')
  assert.equal(words(nest(40, '1', '$((', '))')).length, 1)
  refuses(nest(41, '1', '$((', '))'), 'nested too deep')
  assert.doesNotThrow(() => words(nest(38, '`echo $(a)`')))
  refuses(nest(39, '`echo $(a)`'), 'nested too deep')
  assert.doesNotThrow(() => words(nest(38, 'cat <<E\n$(a)\nE\n')))
  refuses(nest(39, 'cat <<E\n$(a)\nE\n'), 'nested too deep')
})

test('substitutions side by side are not nesting', () => {
  assert.equal(words(`echo ${'$(a)'.repeat(60)}`).length, 61)
  assert.equal(words(`echo ${'$((1))'.repeat(60)}`).length, 1)
})

test('shlexSplit reads words as Python’s shlex does, and refuses what it refuses', () => {
  assert.deepEqual(shlexSplit(` a\tb\\ c 'd "e' "f \\" \\\\ \\n g" '' h"i"j `), ['a', 'b c', 'd "e', 'f " \\ \\n g', '', 'hij'])
  for (const [text, message] of [
    ['a\\', 'No escaped character'],
    ["'a", 'No closing quotation'],
    ['"a', 'No closing quotation'],
    ['"a\\', 'No escaped character'],
  ] as const) {
    assert.throws(() => shlexSplit(text), (e: unknown) => e instanceof ShlexError && e.message === message, text)
  }
})
