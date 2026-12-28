import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { test } from 'node:test'

import { assignments, shellScript, walk, wentTooDeep } from '../lib/ts/guard-commands.ts'
import { at } from '../lib/ts/guard-words.ts'

const run = (command: string): string[] => walk(command, at('/srv'), null).map(([c]) => c.words.join(' '))
const placeOf = (command: string): string | undefined => walk(command, at('/srv'), null).at(-1)?.[1].path
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

function shells(depth: number): string {
  let out = 'ls'
  for (let i = 0; i < depth; i++) out = `bash -c ${quoted(out)}`
  return out
}

test('nothing went too deep before the first command', () => {
  assert.equal(wentTooDeep(), false)
})

test('what a shell, an eval or a source runs is read as commands of its own', () => {
  for (const [command, inner] of [
    ['bash -c ls', ['ls']],
    ['bash -ec ls', ['ls']],
    ['bash -o pipefail -c ls', ['ls']],
    ['bash --norc -c ls', ['ls']],
    ['bash -c -- ls', ['ls']],
    ['bash -c "ls; pwd" x', ['ls', 'pwd']],
    ['bash -c ls <<< pwd', ['ls']],
    ['bash <<< ls', ['ls']],
    ['bash -s <<< ls', ['ls']],
    ['bash - <<< ls', ['ls']],
    ['bash /dev/stdin <<< ls', ['ls']],
    ['busybox sh -c ls', ['ls']],
    ['flock /tmp/l bash -c ls', ['ls']],
    ['eval ls -l', ['ls -l']],
    ['eval bash -c ls', ['bash -c ls', 'ls']],
    ['source /dev/stdin <<< ls', ['ls']],
    ['. - <<< ls', ['ls']],
    ['. -- /dev/stdin <<< ls', ['ls']],
    ['source -- /dev/stdin <<< ls', ['ls']],
  ] as [string, string[]][]) {
    assert.deepEqual(run(command).slice(1), inner, command)
  }
})

test('a script file, and text that only mentions a shell, run nothing the guard can read', () => {
  for (const command of ['bash x.sh <<< ls', 'bash x.sh bash -c ls', 'bash -- x.sh <<< ls', 'source x.sh <<< ls', 'source <<< ls', 'source -- <<< ls', 'source -- x.sh <<< ls', 'source bash <<< ls', '. bash <<< ls', 'echo bash -c ls', 'busybox ls sh', 'busybox', 'other sh', 'cat <<< ls'])
    assert.equal(run(command).length, 1, command)
})

test('the script among a shell’s arguments is found behind its options', () => {
  for (const [args, want] of [
    [['-c', 's'], 1],
    [['x'], 0],
    [['-o', 'pipefail', '-c', 's'], 3],
    [['+O', 'extglob', 's'], 2],
    [['--norc', 's'], 1],
    [['--', '-x'], 1],
    [['-e'], -1],
    [['-'], -1],
    [[], -1],
  ] as [string[], number][]) {
    assert.equal(shellScript(args), want, args.join(' '))
  }
})

test('a command runs in the folder that env, git or an earlier cd gives it', () => {
  const home = process.env.HOME ?? homedir()
  for (const [command, want] of [
    ['ls', '/srv'],
    ['env -C /a ls', '/a'],
    ['env -i -C /a ls', '/a'],
    ['env --chdir /a ls', '/a'],
    ['env --chdir=/a ls', '/a'],
    ['env -C/a ls', '/a'],
    ['env --chdir=a=b ls', '/srv/a=b'],
    ['env -C a=b ls', '/srv/a=b'],
    ['env -Ca=b ls', '/srv/a=b'],
    ['cd a=b; ls', '/srv/a=b'],
    ['env A=1 -C /a ls', '/a'],
    ['env ls -C /a', '/srv'],
    ['env --chdir= ls', '/srv'],
    ['env', '/srv'],
    ['env -C', '/srv'],
    ['git -C /a status', '/a'],
    ['git -c -C /a', '/srv'],
    ['git -c x=y -C /a status', '/a'],
    ['make -C /a', '/srv'],
    ['cd /a && ls', '/a'],
    ['cd -P a; ls', '/srv/a'],
    ['pushd /a; ls', '/a'],
    ['cd; ls', home],
    ['popd /a; ls', '/srv'],
  ] as const) {
    assert.equal(placeOf(command), want, command)
  }
})

test('a variable set by an assignment or an export is known to the commands after it', () => {
  const envAfter = (command: string): [string, string][] => [...(walk(`${command}; ls`, at('/srv'), null).at(-1)?.[1].env ?? [])]
  assert.deepEqual(envAfter('A=/x B=$A/y'), [['A', '/x'], ['B', '/x/y']])
  assert.deepEqual(envAfter('A=/x; export B=$A/y'), [['A', '/x'], ['B', '/x/y']])
  assert.deepEqual(envAfter('export A=/x B=$NOT_SET_A/y$A'), [['A', '/x'], ['B', '$NOT_SET_A/y$A']], 'export expands all its words first')
  assert.deepEqual(envAfter('A=/a; A+=/x'), [['A', '/a/x']])
  assert.deepEqual(envAfter('A=/a A+=/x'), [['A', '/a/x']])
  assert.deepEqual(envAfter('A+=/x L[0]=z'), [['A', '/x'], ['L', 'z']])
  assert.deepEqual(envAfter('A=/x ls'), [], 'one set for a single command is gone after it')
})

test('assignments are read before the command, and after export or env', () => {
  for (const [words, want] of [
    [['if', 'A=1', 'B=2', 'ls', 'C=3'], ['A=1', 'B=2']],
    [['export', 'A=1', 'x', 'B=2'], ['A=1', 'B=2']],
    [['env', '-i', 'A=1', 'ls'], ['A=1']],
    [['ls', 'A=1'], []],
    [['A=1'], ['A=1']],
    [['if'], []],
  ] as [string[], string[]][]) {
    assert.deepEqual(assignments(words), want, words.join(' '))
  }
})

function readAndUnread(command: string): [string[], string[]] {
  const unread: string[] = []
  return [walk(command, at('/srv'), unread).map(([c]) => c.words.join(' ')), unread]
}

test('the lines before one that can’t be read are read, and the rest is handed back', () => {
  assert.deepEqual(readAndUnread("a\nb 'c\nd"), [['a'], ["b 'c\nd"]])
  assert.deepEqual(readAndUnread('a\nb "\nc'), [['a'], ['b "\nc']])
  assert.deepEqual(readAndUnread("\n`'`"), [[], ["\n`'`"]])
  assert.deepEqual(readAndUnread("'a"), [[], ["'a"]])
  assert.deepEqual(readAndUnread('a'), [['a'], []])
  const seven = `a\n${'$(\n'.repeat(7)}'`
  assert.deepEqual(readAndUnread(seven), [[], [seven]], 'after eight tries nothing is trusted')
})

test('eight shells inside each other are followed, and a ninth is handed back as too deep', () => {
  assert.deepEqual(run(shells(8)).at(-1), 'ls')
  assert.equal(wentTooDeep(), false)
  const [read, unread] = readAndUnread(shells(9))
  assert.equal(read.length, 9)
  assert.deepEqual(unread, ['ls'])
  assert.equal(wentTooDeep(), true)
  assert.equal(wentTooDeep(), false, 'asking clears it')
})
