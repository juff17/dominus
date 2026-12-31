export type Change = { path: string; before: string | null; after: string | null }
export type Weakened = { path: string; start?: number; end?: number; why: string }

const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|rb|rs|java|kt|sh)$/
const TEST = /(^|\/)(tests?|__tests__|specs?|e2e)\/|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|rb)$|_spec\.rb$/
const BASELINE = /(^|\/)(ratchets?|baselines?)\/[^/]+\.(txt|json|ya?ml)$|(^|\/)[^/]*baseline[^/]*\.(txt|json|ya?ml)$/
const CHECKS: readonly RegExp[] = [
  /^\.github\/workflows\//,
  /^\.gitlab-ci\.yml$|^\.gitlab\/ci\//,
  /(^|\/)\.pre-commit-config\.yaml$/,
  /(^|\/)(biome|knip|\.oxlintrc)\.jsonc?$/,
  /(^|\/)(\.eslintrc[^/]*|eslint\.config\.[^/]+)$/,
  /(^|\/)\.?ruff\.toml$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)sgconfig[^/]*\.yml$|(^|\/)(ast-grep|\.?semgrep)\//,
  /(^|\/)(\.golangci\.ya?ml|\.shellcheckrc|CODEOWNERS|codecov\.ya?ml|pytest\.ini|tox\.ini)$/,
  /(^|\/)(jest|vitest|playwright)\.config\.[^/]+$/,
  /(^|\/)scripts\/(ci-[^/]+|check\.sh|ratchets\/[^/]+)$|^test\.sh$/,
]

const ASSERTS = /\b(?:assert|expect|should)\b[.\w]*\s*\(|\bself\.assert\w+\s*\(|\bt\.(?:Error|Fatal)f?\s*\(|^\s*assert\s/
const TESTS = /^\s*(?:test|[fx]?it)(?:\.\w+)?\s*\(|^\s*(?:async\s+)?def\s+test_|^\s*func\s+Test/
const CALLS = String.raw`\b(?:test|it|describe|suite)`
const SKIPS = new RegExp(
  [
    String.raw`${CALLS}(?:\.\w+)*\.(?:skip|todo|only|fixme|skipIf)\b`,
    String.raw`\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(`,
    String.raw`\b(?:t|ctx|context|pytest)\.(?:skip|todo)\s*\(`,
    String.raw`\bskip\s*:\s*(?!(?:false|null|undefined|0)\b)\S`,
    String.raw`${CALLS}\s*\(.*(?:\btodo\s*:\s*(?!false\b)\S|\bonly\s*:\s*true\b|[{,]\s*skip\s*[,}])`,
    String.raw`@(?:pytest\.mark|unittest)\.(?:skip|xfail)|\bt\.Skip(?:Now)?\s*\(|#\[ignore`,
  ].join('|'),
)
const ON_A_CONDITION = new RegExp(
  [
    String.raw`\bskip\s*:(?!\s*(?:true\b|[\d'"\x60]))`,
    String.raw`[{,]\s*skip\s*[,}]`,
    String.raw`\bskip(?:If|if|Unless)\b`,
    String.raw`^\s*(?:\}\s*else\s+)?if\s*\(`,
    String.raw`\.skip\(\s*[^\s'"\x60)]`,
  ].join('|'),
)
const TICKET_AND_DATE = /\b[A-Z][A-Z0-9]+-\d+\b.*\b\d{4}-\d{2}-\d{2}\b/
const RUNS_ALONE = /\b(?:test|it|describe|suite)(?:\.\w+)*\.only\b|\bonly\s*:\s*true\b|\b(?:fit|fdescribe)\s*\(/
const MORE_TIME = /\b(?:test|it|describe|jest|vi|this)\.(?:setTimeout|slow)\s*\(/
const TIMEOUT = /time_?out[\w-]*["']?\s*(?:[:=,(]|=>)\s*(\d[\d_]*)/i

const isTest = (path: string): boolean => TEST.test(path) && CODE.test(path)
const isCheck = (path: string): boolean => CHECKS.some(re => re.test(path))
export const isWatched = (path: string): boolean => isTest(path) || BASELINE.test(path) || isCheck(path)

const MOST_READ = 4000
const linesOf = (text: string | null): string[] => (text === null ? [] : text.split('\n').map(l => l.slice(0, MOST_READ)))
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

function tally(lines: readonly string[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const l of lines) out.set(l.trim(), (out.get(l.trim()) ?? 0) + 1)
  return out
}

function without(lines: readonly string[], had: readonly string[]): string[] {
  const left = tally(had)
  return lines.filter(l => {
    const n = left.get(l.trim()) ?? 0
    if (n) left.set(l.trim(), n - 1)
    return !n
  })
}

type Compared = Change & { was: string[]; now: string[] }

function lost(c: Compared, all: readonly Compared[], what: RegExp): number {
  const was = c.was.filter(l => what.test(l))
  const now = c.now.filter(l => what.test(l))
  if (now.length >= was.length) return 0
  const gone = without(was, now)
  const elsewhere = all.filter(o => o !== c).flatMap(o => without(o.now, o.was).filter(l => what.test(l)))
  const moved = gone.length - without(gone, elsewhere).length
  return Math.max(0, was.length - now.length - moved)
}

function added(c: Compared, what: RegExp): number[] {
  const fresh = tally(without(c.now.filter(l => what.test(l)), c.was))
  return c.now.flatMap((l, i) => {
    const n = fresh.get(l.trim()) ?? 0
    if (!n || !what.test(l)) return []
    fresh.set(l.trim(), n - 1)
    return [i + 1]
  })
}

const MOST_LINES = 3

const shapeOf = (line: string): string => line.trim().replace(/\d[\d_]*/g, '#')
const timeoutOf = (line: string): number => Number((TIMEOUT.exec(line)?.[1] ?? '0').replaceAll('_', ''))

function longer(c: Compared): { line: number; from: number; to: number }[] {
  const was = new Map<string, number>()
  for (const l of c.was) if (TIMEOUT.test(l)) was.set(shapeOf(l), Math.max(was.get(shapeOf(l)) ?? 0, timeoutOf(l)))
  return added(c, TIMEOUT).flatMap(line => {
    const text = c.now[line - 1] ?? ''
    const from = was.get(shapeOf(text))
    const to = timeoutOf(text)
    return from !== undefined && to > from ? [{ line, from, to }] : []
  })
}

function raised(c: Compared): Weakened[] {
  const read = (lines: readonly string[]) =>
    new Map(
      lines.flatMap((l, i) => {
        const text = l.trim()
        const m = /(?<=[\s:=,"])\d+(?=,?$)/.exec(text)
        const key = text.slice(0, m?.index).trim()
        return m && key ? [[key, { n: Number(m[0]), line: i + 1 }] as const] : []
      }),
    )
  if (c.before === null) return []
  const was = read(c.was)
  const up = [...read(c.now)].flatMap(([key, { n, line }]) => {
    const old = was.get(key)?.n
    if (old !== undefined && n <= old) return []
    return [{ path: c.path, start: line, end: line, why: old === undefined ? 'Dominus: this baseline now lets one more file break the rule' : `Dominus: this baseline was raised from ${old} to ${n}` }]
  })
  return up.length > MOST_LINES ? [{ path: c.path, why: `Dominus: ${up.length} limits in this baseline were added or raised` }] : up
}

function whySkipped(line: string): string {
  if (RUNS_ALONE.test(line)) return 'Dominus: a test runs alone, so the others in its file are off'
  if (TICKET_AND_DATE.test(line)) return 'Dominus: a test is newly skipped, with a ticket and a date. Check both'
  if (ON_A_CONDITION.test(line)) return 'Dominus: a test is newly skipped on a condition. Check that CI still runs it'
  return 'Dominus: a test is newly skipped, with no ticket and date'
}

function inTests(c: Compared, all: readonly Compared[]): Weakened[] {
  const tests = lost(c, all, TESTS)
  const asserts = lost(c, all, ASSERTS)
  const gone = [tests && plural(tests, 'test'), asserts && plural(asserts, 'assertion')].filter(Boolean).join(' and ')
  if (c.after === null) return gone ? [{ path: c.path, why: `Dominus: a test file was deleted, with ${gone}` }] : []
  const out: Weakened[] = gone ? [{ path: c.path, why: `Dominus: ${gone} removed. Check that nothing is untested now` }] : []
  for (const line of added(c, SKIPS)) out.push({ path: c.path, start: line, end: line, why: whySkipped(c.now[line - 1] ?? '') })
  const had = new Set(c.was.map(shapeOf))
  if (c.before !== null) for (const line of added(c, MORE_TIME)) if (!had.has(shapeOf(c.now[line - 1] ?? ''))) out.push({ path: c.path, start: line, end: line, why: 'Dominus: a test asks for more time' })
  for (const { line, from, to } of longer(c)) out.push({ path: c.path, start: line, end: line, why: `Dominus: a timeout went up from ${from} to ${to}` })
  return out
}

export function weakened(changes: readonly Change[]): Weakened[] {
  const all = changes.filter(c => isWatched(c.path)).map(c => ({ ...c, was: linesOf(c.before), now: linesOf(c.after) }))
  const tests = all.filter(c => isTest(c.path))
  return all.flatMap(c => {
    if (BASELINE.test(c.path)) return raised(c)
    const out = isTest(c.path) ? inTests(c, tests) : []
    if (isCheck(c.path) && c.before !== null && c.before !== c.after) out.push({ path: c.path, why: c.after === null ? 'Dominus: a check was deleted' : 'Dominus: this file decides what the checks catch' })
    return out
  })
}
