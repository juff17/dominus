import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Change, isWatched, weakened } from './weakened.ts'
import { cpuMs } from '../../../../tests/cpu.ts'

const change = (path: string, before: string[] | null, after: string[] | null): Change => ({ path, before: before?.join('\n') ?? null, after: after?.join('\n') ?? null })
const says = (...changes: Change[]): string[] => weakened(changes).map(w => `${w.path}${w.start ? `:${w.start}` : ''} ${w.why.replace('Dominus: ', '')}`)

const CART = ["test('adds', () => {", '  assert.equal(add(1, 2), 3)', '  assert.ok(total())', '})']

test('removed assertions and tests are named', () => {
  assert.deepEqual(says(change('a.test.ts', CART, CART.toSpliced(2, 1))), ['a.test.ts 1 assertion removed. Check that nothing is untested now'])
  assert.deepEqual(says(change('a.test.ts', [...CART, "test('b', () => {", '  expect(1).toBe(1)', '})'], CART)), ['a.test.ts 1 test and 1 assertion removed. Check that nothing is untested now'])
  assert.deepEqual(says(change('tests/cart.py', ['def test_a():', '    assert add(1) == 2'], ['def test_a():', '    add(1)'])), ['tests/cart.py 1 assertion removed. Check that nothing is untested now'])
})

test('a test that grows, or is reworded, says nothing', () => {
  assert.deepEqual(says(change('a.test.ts', CART, [...CART, '// more', 'assert.ok(1)'])), [])
  assert.deepEqual(says(change('a.test.ts', CART, CART.map(l => l.replace('3)', '4)')))), [])
  assert.deepEqual(says(change('new.test.ts', null, CART)), [])
})

test('tests moved to another file are not lost, and a deleted file is told with what went', () => {
  assert.deepEqual(says(change('a.test.ts', CART, null), change('b.test.ts', null, CART)), [])
  assert.deepEqual(says(change('a.test.ts', CART, null), change('b.test.ts', null, CART.toSpliced(2, 1))), ['a.test.ts a test file was deleted, with 1 assertion'])
  assert.deepEqual(says(change('a.test.ts', CART, null)), ['a.test.ts a test file was deleted, with 1 test and 2 assertions'])
})

test('unrelated assertions added elsewhere do not hide lost ones', () => {
  assert.deepEqual(says(change('a.test.ts', CART, CART.toSpliced(1, 2)), change('b.test.ts', null, ["test('x', () => {", '  assert.ok(true)', '  assert.ok(1)', '})'])), ['a.test.ts 2 assertions removed. Check that nothing is untested now'])
})

test('a new skip or only is flagged at its line with what makes it fine or not, an old one is not', () => {
  const now = (line: string) => says(change('a.test.ts', CART, [line, ...CART.slice(1)]))
  const plain = ['a.test.ts:1 a test is newly skipped, with no ticket and date']
  assert.deepEqual(now("test.skip('adds', () => {"), plain)
  assert.deepEqual(now("test('adds', { skip: true }, () => {"), plain)
  assert.deepEqual(now("test('adds', { skip: 'flaky' }, () => {"), plain)
  assert.deepEqual(now("test('adds', { skip: 'ENG-412, back by 2027-01-31' }, () => {"), ['a.test.ts:1 a test is newly skipped, with a ticket and a date. Check both'])
  const byLine = (path: string, line: string) => says(change(path, ['x', ...CART], [line, 'x', ...CART]))
  const conditions = ["test('adds', { skip: !hasTmux && 'no tmux' }, () => {", "test('adds', { skip }, () => {", "if (process.env.CI) t.skip('flaky')", 'describe.skipIf(CI)(', "test.skip(!tmux, 'no tmux')"]
  for (const line of conditions) assert.deepEqual(byLine('a.test.ts', line), ['a.test.ts:1 a test is newly skipped on a condition. Check that CI still runs it'], line)
  for (const line of ["@pytest.mark.skipif(sys.platform == 'win32')", '@unittest.skipUnless(HAS_DB)']) assert.deepEqual(byLine('a_test.py', line), ['a_test.py:1 a test is newly skipped on a condition. Check that CI still runs it'], line)
  for (const line of ['t.skip()', "test('adds', { todo: true }, () => {", "test.skip('a .only call', () => {", "test('adds', { skip: 1 }, () => {"]) assert.deepEqual(byLine('a.test.ts', line), plain, line)
  assert.deepEqual(byLine('a_test.py', "pytest.skip('no db')"), ['a_test.py:1 a test is newly skipped, with no ticket and date'])
  for (const line of ["const SWITCH = { task: 'a', todo: 'b' }", 'const o = { skip: null }', 'const o = { skip: undefined }']) assert.deepEqual(byLine('a.test.ts', line), [], line)
  for (const line of ["test.only('adds', () => {", "test('adds', { only: true }, () => {", "fit('adds', () => {"]) assert.deepEqual(now(line), ['a.test.ts:1 a test runs alone, so the others in its file are off'])
  assert.deepEqual(says(change('a_test.py', ['@pytest.mark.skip', 'def test_a():'], ['', '@pytest.mark.skip', 'def test_a():'])), [])
  assert.deepEqual(says(change('a.test.ts', ['const o = { skip: false }'], ['const o = { skip:  false }'])), [])
})

test('only a timeout that went up is flagged', () => {
  const at = (n: string) => ['await row.waitFor({ timeout: 3000 })', `await page.waitFor({ timeout: ${n} })`]
  assert.deepEqual(says(change('a.test.ts', at('8000'), at('60_000'))), ['a.test.ts:2 a timeout went up from 8000 to 60000'])
  assert.deepEqual(says(change('a.test.ts', at('8000'), at('500'))), [])
  assert.deepEqual(says(change('src/app.ts', at('8000'), at('60000'))), [])
})

test('more time given to an existing test is flagged once', () => {
  const was = ['test.setTimeout(30_000)', ...CART]
  assert.deepEqual(says(change('a.test.ts', CART, was)), ['a.test.ts:1 a test asks for more time'])
  assert.deepEqual(says(change('a.test.ts', CART, ['test.slow()', ...CART])), ['a.test.ts:1 a test asks for more time'])
  assert.deepEqual(says(change('a.test.ts', was, ['test.setTimeout(60_000)', ...CART])), ['a.test.ts:1 a timeout went up from 30000 to 60000'])
  assert.deepEqual(says(change('a.test.ts', ['test.setTimeout(60_000)', ...CART], was)), [], 'less time is no weaker')
  assert.deepEqual(says(change('a.test.ts', CART, ['const timer = setTimeout(done, 5)', ...CART])), [])
  assert.deepEqual(says(change('new.test.ts', null, was)), [])
})

test('a raised or longer baseline is flagged, a lower one is not', () => {
  const file = 'scripts/ratchets/file-size.txt'
  assert.deepEqual(says(change(file, ['a.ts 10', 'b.ts 20', 'c.ts 5'], ['a.ts 12', 'b.ts 19', 'd.ts 1'])), [`${file}:1 this baseline was raised from 10 to 12`, `${file}:3 this baseline now lets one more file break the rule`])
  assert.deepEqual(says(change(file, null, ['a.ts 10'])), [], 'a new rule may start with today’s misses')
  assert.deepEqual(says(change(file, ['a.ts 1'], ['a.ts 2', 'b.ts 1', 'c.ts 1', 'd.ts 1'])), [`${file} 4 limits in this baseline were added or raised`])
})

test('edited checks are flagged, new ones are not', () => {
  assert.deepEqual(says(change('.github/workflows/tests.yml', ['a'], ['b'])), ['.github/workflows/tests.yml this file decides what the checks catch'])
  assert.deepEqual(says(change('scripts/ast-grep/rules/x.yml', ['a'], null)), ['scripts/ast-grep/rules/x.yml a check was deleted'])
  assert.deepEqual(says(change('scripts/ast-grep/rules/new.yml', null, ['a'])), [])
})

test('ordinary source, fixtures and docs are not read', () => {
  for (const path of ['src/app.ts', 'README.md', 'tests/fixtures/a.json', 'backend/latest.ts']) assert.equal(isWatched(path), false, path)
  for (const path of ['src/app.test.ts', 'tests/e2e/world.mjs', 'pkg/cart_test.go', 'biome.json', '.secrets.baseline.json']) assert.equal(isWatched(path), true, path)
})

test('a very long line in a test or a baseline is read at once', () => {
  const long = [
    { path: 'a.test.ts', before: 'test(1)', after: 'assert.'.repeat(9000) },
    { path: 'scripts/ratchets/x.txt', before: 'a 1', after: `a ${' '.repeat(60_000)}x` },
  ]
  assert.ok(cpuMs(() => void weakened(long)) < 1000)
  const far = (pad: number) => says(change('a.test.ts', CART, [`${' '.repeat(pad)}test.skip('adds', () => {`, ...CART.slice(1)])).filter(s => s.includes('newly skipped')).length
  assert.deepEqual([far(100), far(5000)], [1, 0], 'only the start of a line is read')
})
