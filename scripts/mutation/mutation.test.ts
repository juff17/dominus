import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { ROOT } from '../files.ts'
import { AREAS } from './areas.ts'
import { makeCopy } from './copy.ts'
import { reachedFrom, reaches } from './coverage.ts'
import { type Match, type Mutant, RULES, linesIn, mutantsOf, onLines } from './mutants.ts'
import { drops, raised, report, scoreOf, setAside, type Tally } from './score.ts'

function mutantsIn(t: TestContext, code: string): Mutant[] {
  const dir = mkdtempSync(join(tmpdir(), 'mutants-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'a.ts')
  writeFileSync(file, code)
  const matches: Match[] = JSON.parse(execFileSync(join(ROOT, 'node_modules/.bin/ast-grep'), ['scan', '--inline-rules', RULES, '--json=compact', file], { encoding: 'utf8' }))
  return mutantsOf(new Map([[file, code]]), matches)
}
const nows = (mutants: readonly Mutant[]): string[] => mutants.map(m => m.now).sort()

const mutant = (over: Partial<Mutant> = {}): Mutant => ({ file: 'a.ts', at: 0, line: 2, lastLine: 2, kind: '<', was: 'a < b', now: 'a <= b', place: 'f, after x', code: '', ...over })
const tally = (over: Partial<Tally> = {}): Tally => ({ area: 'guard', caught: 9, timedOut: 0, survivors: [mutant()], harmless: 0, ...over })

test('each kind of code is broken in its own way', t => {
  const broken = (code: string): string[] => nows(mutantsIn(t, code))
  assert.deepEqual(broken('f(a >= b)\n'), [';', 'f(a > b)'])
  assert.deepEqual(broken('const x = a && b\n'), ['const x = a || b'])
  assert.deepEqual(broken('const x = a ?? b\n'), ['const x = (a && b)', 'const x = b'])
  assert.deepEqual(broken('const x = a ?? b ?? c\n'), ['const x = ((a ?? b) && c)', 'const x = (a && b) ?? c', 'const x = b ?? c', 'const x = c'])
  assert.deepEqual(broken('const x = a - 1\n'), ['const x = a + 1'])
  assert.deepEqual(broken('const x = a + b\n'), [])
  assert.deepEqual(broken('const x = !a.some(p)\n'), ['const x = !a.every(p)', 'const x = a.some(p)'])
  assert.deepEqual(broken('const x: true = true\n'), ['const x: true = false'])
  assert.deepEqual(broken('if (on) x = 1\n'), ['if (!(on)) x = 1'])
  assert.deepEqual(broken('if (xs.some(x => x === 1)) y = 1\n'), ['if (!(xs.some(x => x === 1))) y = 1', 'if (xs.every(x => x === 1)) y = 1', 'if (xs.some(x => x !== 1)) y = 1'])
  assert.deepEqual(broken('const x = on ? 1 : 2\n'), ['const x = !(on) ? 1 : 2'])
  assert.deepEqual(broken('const f = () => name\n'), ['const f = () => undefined'])
  assert.deepEqual(broken('function f() {\n  return name\n}\n'), ['return undefined'])
})

test('a break is made once, and never where nothing could notice it', t => {
  assert.deepEqual(nows(mutantsIn(t, 'if (a === b) x = 1\n')), ['if (a !== b) x = 1'])
  assert.deepEqual(mutantsIn(t, 'function f() {\n  return null\n}\n'), [])
  assert.deepEqual(mutantsIn(t, "LOG.warn('failed', { again: a === b })\n"), [])
})

test('a break lands on the right bytes after letters that take more than one', t => {
  const [found] = mutantsIn(t, "const é = '  ’'\nconst x = a === b\n")
  assert.equal(found?.code, "const é = '  ’'\nconst x = a !== b\n")
  assert.deepEqual([found?.line, found?.was, found?.now], [2, 'const x = a === b', 'const x = a !== b'])
})

test('a break is placed by the function or method it is in and the line before it', t => {
  const code = 'const f = () => {\n  if (g()) {\n    a(1)\n  }\n}\nclass C {\n  m(x) {\n    a(2)\n  }\n}\n'
  assert.deepEqual(mutantsIn(t, code).filter(m => m.now === ';').map(m => m.place), ['f, after if (g()) {', 'm, after m(x) {'])
})

test('only breaks on the lines a branch changed are kept', () => {
  const lines = linesIn('--- a/a.ts\n+++ b/a.ts\n@@ -4,0 +5,2 @@ f\n+x\n+y\n@@ -9,3 +11,0 @@\n-z\n--- a/b.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-q\n+r\n')
  assert.deepEqual([...lines], [['a.ts', [[5, 6]]], ['b.ts', [[1, 1]]]])
  const at = (line: number, lastLine = line, file = 'a.ts'): Mutant => mutant({ file, line, lastLine })
  const all = [at(4), at(5), at(6), at(7), at(3, 5), at(11), at(5, 5, 'c.ts')]
  assert.deepEqual(onLines(all, lines), [all[1], all[2], all[4]])
})

test('a score is the share caught, rounded down so that one more survivor always shows', () => {
  assert.equal(scoreOf(tally()), 90)
  assert.equal(scoreOf({ caught: 1999, survivors: [mutant()] }), 99.9)
  assert.equal(scoreOf({ caught: 0, survivors: [] }), 100)
})

test('a score below its baseline fails, and an equal or better one does not', () => {
  assert.equal(drops([tally()], { guard: 90.1 }).length, 1)
  assert.deepEqual(drops([tally()], { guard: 90 }), [])
  assert.match(drops([tally()], {})[0] ?? '', /no saved score/)
})

test('saving only ever raises a baseline, and keeps the areas that did not run', () => {
  assert.deepEqual(raised([tally()], { guard: 95, redaction: 80 }), { guard: 95, redaction: 80 })
  assert.deepEqual(raised([tally()], { guard: 50, redaction: 80 }), { guard: 90, redaction: 80 })
})

test('a harmless entry covers one break, and one that is stale, unclear or without a reason is a problem', () => {
  const entry = { file: 'a.ts', was: 'a < b', now: 'a <= b', why: 'they are never equal' }
  const twin = mutant({ line: 7, place: 'g, after x' })
  assert.deepEqual(setAside([mutant(), mutant({ now: 'a > b' })], [entry]), { left: [mutant({ now: 'a > b' })], problems: [] })
  assert.match(setAside([mutant(), twin], [entry]).problems[0] ?? '', /more than one line.*\n {2}for line 2: "f, after x"\n {2}for line 7: "g, after x"/)
  assert.deepEqual(setAside([mutant(), twin], [{ ...entry, place: 'g, after x' }]), { left: [mutant()], problems: [] })
  assert.match(setAside([], [entry]).problems[0] ?? '', /code changed/)
  assert.match(setAside([mutant()], [{ ...entry, why: ' ' }]).problems[0] ?? '', /reason/)
})

test('a survivor is listed with its file, its line and the change', () => {
  assert.equal(report(tally()), 'guard: 90 (9 of 10 caught, 0 by running out of time, 0 harmless left out)\n  a.ts:2 [<]\n    - a < b\n    + a <= b')
})

test('each area names code that exists and never a test', () => {
  const paths = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
  for (const area of AREAS) {
    const code = paths.filter(p => area.code.test(p))
    assert.ok(code.length > 0, area.name)
    assert.deepEqual(code.filter(p => p.endsWith('.test.ts')), [])
    assert.ok(paths.some(p => area.tests.test(p)), area.name)
  }
})

test('a test file reaches a break when the innermost block around it ran, in any of its processes', () => {
  const ranges = (inner: number): { ranges: { startOffset: number; endOffset: number; count: number }[] }[] => [
    { ranges: [{ startOffset: 0, endOffset: 100, count: 1 }] },
    { ranges: [{ startOffset: 10, endOffset: 50, count: 3 }, { startOffset: 20, endOffset: 30, count: inner }] },
  ]
  const from = (...inner: number[]): ReturnType<typeof reachedFrom> => reachedFrom([{ result: inner.map(n => ({ url: 'file:///copy/a.ts', functions: ranges(n) })) }], '/copy')
  assert.deepEqual([5, 15, 25, 30, 100].map(at => reaches(from(0), 'a.ts', at)), [true, true, false, true, false])
  assert.equal(reaches(from(0, 1), 'a.ts', 25), true)
  assert.equal(reaches(from(1), 'b.ts', 25), false)
})

const isGone = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

test('a copy runs a test in a world of its own, and leaves nothing running, on time or late', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'copy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const copy = makeCopy(dir)
  const pidFile = join(dir, 'pid')
  const helper = `import { spawn } from 'node:child_process'\nimport { writeFileSync } from 'node:fs'\nimport { test } from 'node:test'\nconst child = spawn('sleep', ['600'], { stdio: 'ignore' })\nchild.unref()\nwriteFileSync('${pidFile}', String(child.pid))\n`
  for (const [body, ms, want] of [
    ["test('x', () => {})", 60_000, 'passed'],
    ["test('x', () => { throw new Error('no') })", 60_000, 'failed'],
    ["test('x', () => { for (;;); })", 3000, 'timed out'],
    [`test('x', () => { if (!process.env.HOME?.startsWith('${dir}')) throw new Error('not its own home') })`, 60_000, 'passed'],
  ] as const) {
    copy.write('backend/probe.test.ts', `${helper}${body}\n`)
    // ast-grep-ignore: await-in-loop
    assert.equal((await copy.run('backend/probe.test.ts', ms)).outcome, want, body)
    assert.ok(existsSync(pidFile))
    const pid = Number(readFileSync(pidFile, 'utf8'))
    // ast-grep-ignore: await-in-loop
    for (const end = Date.now() + 5000; !isGone(pid) && Date.now() < end; ) await new Promise(resolve => setImmediate(resolve))
    assert.ok(isGone(pid), `${body} left its helper running`)
    rmSync(pidFile)
  }
})
