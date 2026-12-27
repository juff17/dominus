import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Change, isWatched, weakened } from './weakened.ts'
import { cpuMs } from '../../tests/cpu.ts'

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

test('a new skip or only is flagged at its line, an old one is not', () => {
  assert.deepEqual(says(change('a.test.ts', CART, ["test.skip('adds', () => {", ...CART.slice(1)])), ['a.test.ts:1 a test is newly skipped, or runs alone'])
  assert.deepEqual(says(change('a.test.ts', CART, ["test('adds', { skip: true }, () => {", ...CART.slice(1)])), ['a.test.ts:1 a test is newly skipped, or runs alone'])
  assert.deepEqual(says(change('a_test.py', ['@pytest.mark.skip', 'def test_a():'], ['', '@pytest.mark.skip', 'def test_a():'])), [])
  assert.deepEqual(says(change('a.test.ts', ['const o = { skip: false }'], ['const o = { skip:  false }'])), [])
})

test('only a timeout that went up is flagged', () => {
  const at = (n: string) => ['await row.waitFor({ timeout: 3000 })', `await page.waitFor({ timeout: ${n} })`]
  assert.deepEqual(says(change('a.test.ts', at('8000'), at('60_000'))), ['a.test.ts:2 a timeout went up from 8000 to 60000'])
  assert.deepEqual(says(change('a.test.ts', at('8000'), at('500'))), [])
  assert.deepEqual(says(change('src/app.ts', at('8000'), at('60000'))), [])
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
