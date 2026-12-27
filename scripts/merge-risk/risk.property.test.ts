import assert from 'node:assert/strict'

import { fc, holds } from '../../tests/property.ts'
import { type PrFile, Risk, judge, mainIsGreen } from './risk.ts'
import { LOGIN } from '../../tests/fixtures/names.ts'

const BOT = 'dependabot[bot]'
const author = fc.constantFrom(LOGIN, BOT)
const name = fc.string({ unit: fc.constantFrom('a', 'b', 'z', '-', '1'), minLength: 1, maxLength: 5 })
const within = (...folders: string[]) => (end: string) => fc.tuple(fc.constantFrom(...folders), name).map(([folder, n]) => `${folder}${n}${end}`)

const docs = fc.oneof(fc.constant('README.md'), within('docs/', 'changelog.d/')('.md'))
const tests = fc.oneof(within('backend/', 'scripts/')('.test.ts'), within('tests/', 'desktop/tests/')('.mjs'))
const code = fc.oneof(
  within('backend/', 'desktop/src/', 'scripts/', '')('.ts'),
  within('.github/workflows/')('.yml'),
  within('plugins/dominus/skills/')('/SKILL.md'),
  fc.constantFrom('install.sh', 'test.sh', 'AGENTS.md', 'CLAUDE.md', 'docs/constraints.md', 'docs/api/openapi.yaml'),
)

const added = (filename: string): PrFile => ({ filename, status: 'modified', additions: 1, deletions: 0, patch: '+x' })
const file = fc
  .record({ filename: fc.oneof(docs, tests, code, fc.constantFrom('package.json', 'package-lock.json')), status: fc.constantFrom('added', 'modified', 'renamed', 'removed'), deletions: fc.nat(1), patch: fc.constantFrom('+x', "+test.skip('x')", '-    "a": "1.2.3",\n+    "a": "1.2.4",') })
  .map((f): PrFile => ({ ...f, additions: 1 }))

const bumped: PrFile = { ...added('package.json'), patch: '-    "a": "1.2.3",\n+    "a": "1.2.4",' }
const harmless = fc.oneof(fc.array(docs.map(added), { maxLength: 4 }), fc.array(tests.map(added), { maxLength: 4 }), fc.array(fc.constant(bumped), { maxLength: 4 }))

const risk = (files: readonly PrFile[], by: string) => judge(files, by).risk

holds('a PR that touches code, CI, the installer or a rule agents follow is never low risk, whatever else is in it', fc.property(fc.oneof(fc.array(file, { maxLength: 4 }), harmless), code, fc.constantFrom('+x', undefined), fc.nat(4), author, (others, filename, patch, at, by) => assert.equal(risk(others.toSpliced(at, 0, { ...added(filename), patch }), by), Risk.High)))

holds('one more file never makes a PR that needs review low risk', fc.property(fc.array(file, { minLength: 1, maxLength: 4 }), file, author, (files, more, by) => {
  if (risk(files, by) === Risk.High) assert.equal(risk([...files, more], by), Risk.High)
}))

holds('the order of the files changes nothing', fc.property(
  fc.array(file, { maxLength: 5 }).chain(files => fc.tuple(fc.constant(files), fc.shuffledSubarray(files, { minLength: files.length }))),
  author,
  ([files, shuffled], by) => assert.equal(risk(shuffled, by), risk(files, by)),
))

const onlyDocsOrTests = fc.oneof(fc.array(docs, { minLength: 1, maxLength: 4 }), fc.array(tests, { minLength: 1, maxLength: 4 }))

holds('only docs, or only added tests, are low risk from anyone', fc.property(onlyDocsOrTests, author, (paths, by) => assert.equal(risk(paths.map(added), by), Risk.Low)))

const version = fc.tuple(fc.nat(2), fc.nat(2), fc.nat(20))
const bump = fc.record({ from: version, to: fc.oneof(version, fc.nat(20)) })

holds('a dependabot PR is low risk only when every version stays on its major and minor', fc.property(fc.array(bump, { minLength: 1, maxLength: 4 }), bumps => {
  const moves = bumps.map(({ from, to }) => ({ from, to: typeof to === 'number' ? [from[0], from[1], to] : to }))
  const patch = moves.flatMap(({ from, to }, i) => [`-    "p${i}": "${from.join('.')}",`, `+    "p${i}": "${to.join('.')}",`]).join('\n')
  const isPatchOnly = moves.every(({ from, to }) => from[0] === to[0] && from[1] === to[1])
  assert.equal(risk([{ ...added('package.json'), patch }], BOT), isPatchOnly ? Risk.Low : Risk.High)
}))

const HOUR = 3600 * 1000
const NOW = Date.parse('2026-12-20T12:00:00Z')
const run = ([hoursAgo, conclusion]: [number, string]) => ({ conclusion, status: 'completed', createdAt: new Date(NOW - hoursAgo * HOUR).toISOString(), event: 'push' })
const anyRun = fc.tuple(fc.nat(30 * 24), fc.constantFrom('success', 'failure', 'cancelled', 'skipped', 'timed_out')).map(run)
const redRun = fc.tuple(fc.nat(14 * 24), fc.constantFrom('failure', 'timed_out', 'startup_failure')).map(run)

holds('main is never green with a red run in the last two weeks', fc.property(fc.array(anyRun, { maxLength: 6 }), redRun, fc.nat(6), (runs, bad, at) => assert.notEqual(mainIsGreen(runs.toSpliced(at, 0, bad), NOW), null)))
