import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { FUZZERS, parseArgs, repeatOf, verdictOf } from '../fuzz/run.mjs'
import { BIN, REPO, failure } from '../harness.mjs'

const read = path => readFileSync(join(REPO, path), 'utf8')
const doc = read('docs/fuzzing.md')
const rows = doc
  .slice(doc.indexOf('| Surface |'))
  .split('\n')
  .filter(l => l.startsWith('| '))
  .slice(1)
  .map(l => l.split('|').slice(1, -1).map(c => c.trim()))
const { jobs, on } = parse(read('.github/workflows/fuzz.yml'))

test('every surface has a fuzzer that exists or a reason it has none, and every fuzzer has a surface', () => {
  const named = rows.map(([, fuzzer]) => fuzzer.replaceAll('`', ''))
  assert.ok(rows.length > 15)
  assert.deepEqual(rows.filter(([surface, , why]) => !surface || !why), [])
  assert.deepEqual(named.filter(n => n !== 'none' && !FUZZERS.includes(n)), [])
  assert.deepEqual(FUZZERS.filter(f => !named.includes(f)), [])
})

test('every command and hook is on the list', () => {
  const surfaces = rows.map(([surface]) => surface).join('\n')
  const hooks = Object.values(JSON.parse(read('plugins/dominus/hooks/hooks.json')).hooks).flat().flatMap(h => h.hooks.map(x => /hooks\/([\w.-]+)/.exec(x.command)?.[1] ?? /bin\/([\w-]+)/.exec(x.command)?.[1]))
  const commands = readdirSync(BIN).filter(name => name !== 'lib')
  const missing = [...commands, ...hooks].filter(name => !new RegExp(`(?<![\\w-])${name.replaceAll('.', '\\.')}(?![\\w-])`).test(surfaces))
  assert.deepEqual(missing, [], failure('Give each a fuzzer in tests/fuzz/targets, or a reason, in the table of docs/fuzzing.md:', missing))
})

test('the fuzzers run every night, by hand and for a release, and never on a commit, a PR or a merge', () => {
  assert.deepEqual(Object.keys(on).sort(), ['schedule', 'workflow_dispatch'])
  assert.match(jobs.fuzz.strategy.matrix.fuzzer, /fromJSON\(needs\.list\.outputs\.fuzzers\)/)
  assert.equal(on.workflow_dispatch.inputs.cases.default, /^FUZZ_CASES=(\d+)$/m.exec(read('scripts/release.sh'))?.[1])
  assert.ok(Number(on.workflow_dispatch.inputs.cases.default) >= 100_000)
  assert.doesNotMatch(read('.github/workflows/tests.yml'), /fuzz/)
  assert.doesNotMatch(read('.pre-commit-config.yaml'), /fuzz/)
  assert.match(read('test.sh'), /suites=\(unit contract api desktop hub mods\)/)
})

test('a run passes only when nothing failed and it ran every case it was asked for', () => {
  assert.equal(verdictOf('forge', { seed: 1, asked: 10, n: 10, failed: 0 }).exit, 0)
  assert.equal(verdictOf('forge', { seed: 1, asked: 10, n: 10, failed: 1 }).exit, 1)
  assert.equal(verdictOf('forge', { seed: 1, asked: 10, n: 9, failed: 0 }).exit, 1)
  assert.equal(verdictOf('forge', { seed: 1, n: 0, failed: 0 }).exit, 1)
  assert.match(verdictOf('forge', { seed: 1, asked: 100_000, n: 100_000, failed: 0 }).text, /100000 cases from seed 1, none failed/)
})

test('the command a failure prints is one the fuzzer takes, and a wrong one is refused', () => {
  assert.deepEqual(parseArgs(repeatOf('forge', 7, 42).split(' ').slice(4)), { target: 'forge', seed: 7, at: 42 })
  assert.equal(parseArgs(['api', '--seed=20590001234']).seed, 590001234)
  for (const argv of [[], ['nope'], ['forge', '--cases=0'], ['forge', '--cases=x'], ['forge', '--what=1'], ['forge', '7']]) assert.throws(() => parseArgs(argv))
})
