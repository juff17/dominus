import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { affectedTests } from '../affected/affected.ts'
import { ROOT, trackedFiles } from '../files.ts'
import { AREAS, type Area } from './areas.ts'
import { type Copy, killAll, makeCopy } from './copy.ts'
import { type Reached, reachedIn, reaches } from './coverage.ts'
import { type Match, type Mutant, RULES, inOrder, linesIn, mutantsOf, onLines } from './mutants.ts'
import { type Baseline, type Harmless, type Tally, drops, raised, report, scoreOf, setAside } from './score.ts'

const BASELINE = join(ROOT, 'scripts/mutation/baseline.json')
const HARMLESS = join(ROOT, 'scripts/mutation/harmless.json')
const SLOWEST = 4
const SPARE_MS = 5000
const PATIENCE = 3

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    changed: { type: 'boolean', default: false },
    base: { type: 'string', default: 'origin/main' },
    file: { type: 'string', multiple: true, default: [] },
    save: { type: 'boolean', default: false },
    workers: { type: 'string', default: String(Math.max(1, Math.floor(availableParallelism() / 3))) },
  },
})

function fail(message: string): never {
  console.error(message)
  process.exit(2)
}

const unknown = positionals.filter(name => !AREAS.some(a => a.name === name))
if (unknown.length > 0) fail(`No area is called ${unknown.join(' or ')}. The areas are ${AREAS.map(a => a.name).join(', ')}.`)
const partial = values.changed || values.file.length > 0
if (partial && values.save) fail('--save needs the whole area, so leave out --changed and --file.')
const workers = Number(values.workers)
if (!Number.isInteger(workers) || workers < 1) fail('--workers takes a whole number from 1.')

const git = (...args: string[]): string => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 })
const files = trackedFiles()
const areas = AREAS.filter(a => positionals.length === 0 || positionals.includes(a.name))
const strays = values.file.filter(path => !files.has(path) || !areas.some(a => a.code.test(path)))
if (strays.length > 0) fail(`Not in ${areas.map(a => a.name).join(', ')}: ${strays.join(', ')}`)
const codeOf = (area: Area): string[] => [...files.keys()].filter(path => area.code.test(path)).sort()

function find(paths: string[]): Mutant[] {
  const out = execFileSync(join(ROOT, 'node_modules/.bin/ast-grep'), ['scan', '--inline-rules', RULES, '--json=compact', ...paths], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 300_000 })
  const matches: Match[] = JSON.parse(out)
  return mutantsOf(files, matches)
}

function changedLines(): ReturnType<typeof linesIn> {
  const from = git('merge-base', 'HEAD', values.base).trim()
  const lines = new Map(linesIn(git('diff', '-U0', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', from)))
  for (const path of git('ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) lines.set(path, [[1, Number.MAX_SAFE_INTEGER]])
  return lines
}

const baseline: Baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
const harmless: Harmless[] = JSON.parse(readFileSync(HARMLESS, 'utf8'))
const lines = values.changed ? changedLines() : null
const problems: string[] = []
const jobs: { area: Area; mutant: Mutant; tests: string[] }[] = []
const tallies = new Map<Area, Tally>()

for (const area of areas) {
  const code = codeOf(area)
  const all = find(code)
  if (all.length === 0) fail(`Nothing to break was found in ${area.name}, so its score would mean nothing. Check its paths in scripts/mutation/areas.ts and the rules in scripts/mutation/mutants.ts.`)
  const aside = setAside(all, harmless.filter(h => area.code.test(h.file)))
  problems.push(...aside.problems)
  const testsOf = new Map(code.map(path => [path, affectedTests(files, [path]).filter(t => area.tests.test(t))]))
  const left = (lines ? onLines(aside.left, lines) : aside.left).filter(m => values.file.length === 0 || values.file.includes(m.file))
  tallies.set(area, { area: area.name, caught: 0, timedOut: 0, survivors: [], harmless: all.length - aside.left.length })
  for (const mutant of left) jobs.push({ area, mutant, tests: testsOf.get(mutant.file) ?? [] })
}
if (problems.length > 0) fail(problems.join('\n'))

const started = performance.now()
const dir = mkdtempSync(join(tmpdir(), 'dominus-mutation-'))
process.on('exit', () => {
  killAll()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(130))

const took = new Map<string, number>()
const reached = new Map<string, Reached>()

async function each<T>(items: readonly T[], copies: readonly Copy[], work: (item: T, copy: Copy) => Promise<void>): Promise<void> {
  const queue = items.values()
  await Promise.all(copies.map(async copy => {
    // ast-grep-ignore: await-in-loop
    for (const item of queue) await work(item, copy)
  }))
}

async function stillPasses(copy: Copy): Promise<void> {
  for (const test of tests) {
    // ast-grep-ignore: await-in-loop
    const { outcome, out } = await copy.run(test, 300_000)
    if (outcome !== 'passed') fail(`${test} ${outcome} once every break was undone, so a break left something behind and the scores can't be trusted:\n${out}`)
  }
}

async function runUnbroken(test: string, copy: Copy): Promise<void> {
  const from = performance.now()
  const { outcome, out } = await copy.run(test, 300_000, join(dir, 'coverage', test))
  took.set(test, performance.now() - from)
  if (outcome !== 'passed') fail(`${test} ${outcome} with nothing broken, so no score would mean anything:\n${out}`)
  reached.set(test, reachedIn(join(dir, 'coverage', test), copy.root))
}

async function isCaught(mutant: Mutant, tests: readonly string[], copy: Copy): Promise<'failed' | 'timed out' | null> {
  copy.write(mutant.file, mutant.code)
  try {
    for (const test of tests) {
      const limit = (took.get(test) ?? 0) * SLOWEST + SPARE_MS
      // ast-grep-ignore: await-in-loop
      const { outcome } = await copy.run(test, limit)
      // ast-grep-ignore: await-in-loop
      const sure = outcome === 'timed out' ? (await copy.run(test, limit * PATIENCE)).outcome : outcome
      if (sure !== 'passed') return sure
    }
    return null
  } finally {
    copy.write(mutant.file, files.get(mutant.file) ?? '')
  }
}

const tests = [...new Set(jobs.flatMap(j => j.tests))]
if (jobs.length > 0) {
  const copies = Array.from({ length: Math.min(workers, jobs.length) }, (_, i) => makeCopy(join(dir, String(i))))
  await each(tests, copies, runUnbroken)
  let done = 0
  await each(jobs, copies, async ({ area, mutant, tests: reach }, copy) => {
    const quickest = reach.filter(t => reaches(reached.get(t), mutant.file, mutant.at)).sort((a, b) => (took.get(a) ?? 0) - (took.get(b) ?? 0))
    const how = await isCaught(mutant, quickest, copy)
    const tally = tallies.get(area)
    if (!tally) return
    if (how) tally.caught += 1
    else tally.survivors.push(mutant)
    if (how === 'timed out') tally.timedOut += 1
    done += 1
    if (done % 100 === 0) console.error(`${done} of ${jobs.length}, ${Math.round((performance.now() - started) / 1000)} s`)
  })
  await Promise.all(copies.map(stillPasses))
}

const results = [...tallies.values()]
for (const t of results) t.survivors.sort(inOrder)
for (const t of results) if (!partial || t.caught + t.survivors.length > 0) console.log(report(t))
if (partial && jobs.length === 0) console.log(`Nothing to break in those lines of ${areas.map(a => a.name).join(', ')}.`)
console.log(`${jobs.length} breaks in ${Math.round((performance.now() - started) / 1000)} s`)

const saved = values.save ? raised(results, baseline) : baseline
if (values.save) {
  writeFileSync(BASELINE, `${JSON.stringify(saved, null, 2)}\n`)
  for (const t of results) console.log(`${t.area}: saved ${saved[t.area]}, scored ${scoreOf(t)}`)
}
const lower = drops(partial ? results.filter(t => t.caught + t.survivors.length > 0) : results, saved)
for (const line of lower) console.error(line)
process.exitCode = lower.length > 0 ? 1 : 0
