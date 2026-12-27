export type Counts = Map<string, number>

export type Context = {
  files: Map<string, string>
  tool: (bin: string, args: string[]) => string
}

export type Ratchet = {
  name: string
  baseline: string
  collect: (ctx: Context) => Counts
  fix: string
}

export type Diff = {
  added: [string, number][]
  grown: [string, number, number][]
  stale: [string, number, number][]
}

const CODE = /\.(ts|tsx|mts|cts|mjs|cjs|js|sh|py)$/

export const SOURCE_BUDGET = 500
export const TEST_BUDGET = 800

export function isCode(path: string): boolean {
  return CODE.test(path) && !path.endsWith('.d.ts')
}

export function isTest(path: string): boolean {
  return /\.test\.[^/]+$/.test(path) || /(^|\/)tests\//.test(path)
}

export function budgetFor(path: string): number {
  return isTest(path) ? TEST_BUDGET : SOURCE_BUDGET
}

export function countLines(text: string): number {
  return text.split('\n').filter(l => l.trim() !== '').length
}

const SUPPRESSIONS = [
  /biome-ignore(-all|-start)?\b/,
  /@ts-(ignore|expect-error|nocheck)\b/,
  /\bshellcheck\s+disable=/,
  /(eslint|oxlint)-disable/,
  /#\s*noqa\b/,
  /#\s*type:\s*ignore\b/,
  /\bpyright:\s*ignore\b/,
]

export function countSuppressions(text: string): number {
  return text.split('\n').filter(l => SUPPRESSIONS.some(re => re.test(l))).length
}

export const fileSize: Ratchet = {
  name: 'file-size',
  baseline: 'scripts/ratchets/file-size.txt',
  collect({ files }) {
    const out: Counts = new Map()
    for (const [path, text] of files) {
      if (!isCode(path)) continue
      const n = countLines(text)
      if (n > budgetFor(path)) out.set(path, n)
    }
    return out
  },
  fix: `Code files hold at most ${SOURCE_BUDGET} non-blank lines, tests ${TEST_BUDGET}. Split the file into focused modules. A file in the baseline may shrink but never grow.`,
}

export const suppressions: Ratchet = {
  name: 'suppressions',
  baseline: 'scripts/ratchets/suppressions.txt',
  collect({ files }) {
    const out: Counts = new Map()
    for (const [path, text] of files) {
      if (!isCode(path) || path.startsWith('scripts/ratchets/')) continue
      const n = countSuppressions(text)
      if (n > 0) out.set(path, n)
    }
    return out
  },
  fix: 'A new biome-ignore, @ts-ignore, @ts-expect-error, shellcheck disable or noqa appeared. Fix the code the rule flags instead of silencing it.',
}

export function countMatches(json: string, tracked: Map<string, string>): Counts {
  const out: Counts = new Map()
  for (const m of JSON.parse(json || '[]') as { file: string }[]) {
    const path = m.file.replace(/^\.\//, '')
    if (tracked.has(path)) out.set(path, (out.get(path) ?? 0) + 1)
  }
  return out
}

export function countUnusedExports(json: string): Counts {
  const out: Counts = new Map()
  const report = JSON.parse(json) as { issues: { file: string; exports?: unknown[]; types?: unknown[] }[] }
  for (const issue of report.issues) {
    const n = (issue.exports?.length ?? 0) + (issue.types?.length ?? 0)
    if (n > 0) out.set(issue.file, n)
  }
  return out
}

export const comments: Ratchet = {
  name: 'comments',
  baseline: 'scripts/ratchets/comments.txt',
  collect: ctx => countMatches(ctx.tool('ast-grep', ['scan', '--rule', 'scripts/ast-grep/comments.yml', '--json=compact', '.']), ctx.files),
  fix: 'A code comment appeared. Dominus code carries no comments: name things so the code explains itself, and put a rule the code cannot show in docs/constraints.md. Lint and type directives are fine.',
}

export const unusedExports: Ratchet = {
  name: 'unused-exports',
  baseline: 'scripts/ratchets/unused-exports.txt',
  collect: ctx => countUnusedExports(ctx.tool('knip', ['--no-progress', '--no-exit-code', '--reporter', 'json', '--include', 'exports,types'])),
  fix: 'An export nothing imports appeared. Drop the export keyword, or delete the code if nothing uses it.',
}

const STYLED = /^desktop\/src\/renderer\/.*\.(css|tsx?)$/
const isStyled = (path: string): boolean => STYLED.test(path) && !isTest(path) && !path.endsWith('/theme.css')

function countIn(files: Map<string, string>, pattern: RegExp): Counts {
  const out: Counts = new Map()
  for (const [path, text] of files) {
    const n = isStyled(path) ? (text.match(pattern)?.length ?? 0) : 0
    if (n > 0) out.set(path, n)
  }
  return out
}

export const inlineStyles: Ratchet = {
  name: 'inline-styles',
  baseline: 'scripts/ratchets/inline-styles.txt',
  collect: ctx => countIn(ctx.files, /style=\{\{/g),
  fix: 'A new inline style appeared in the desktop app. Use a class from app.css or a part from parts.tsx, so the same thing looks the same on every page.',
}

const RAW_LOOK = /#[0-9a-f]{6}\b|\brgba?\(|(?:font-size|border-radius): *\d+(?:\.\d+)?px|(?:fontSize|borderRadius): *[1-9]/gi

export const rawLooks: Ratchet = {
  name: 'raw-looks',
  baseline: 'scripts/ratchets/raw-looks.txt',
  collect: ctx => countIn(ctx.files, RAW_LOOK),
  fix: 'A color, text size or corner was typed by hand in the desktop app. Use a variable from theme/verdigris.json, such as var(--accent), var(--text-sm) or var(--radius-md).',
}

export const droppedErrors: Ratchet = {
  name: 'dropped-errors',
  baseline: 'scripts/ratchets/dropped-errors.txt',
  collect: ctx => countMatches(ctx.tool('ast-grep', ['scan', '--rule', 'scripts/ast-grep/dropped-errors.yml', '--json=compact', '.']), ctx.files),
  fix: "A catch throws its error away. Name it (catch (err)) and show it to the user, rethrow it, or log it: warnOnce(log, 'what failed', err, { path }) from backend/core/log.ts stays quiet about a missing file and says the rest once.",
}

export const fixedWaits: Ratchet = {
  name: 'fixed-waits',
  baseline: 'scripts/ratchets/fixed-waits.txt',
  collect: ctx => countMatches(ctx.tool('ast-grep', ['scan', '--rule', 'scripts/ast-grep/fixed-waits.yml', '--json=compact', '.']), ctx.files),
  fix: 'A test waits a fixed time. Too short, it fails on a busy machine, and a check that nothing happened passes before anything could. Wait for the thing itself (an event, a promise, or a loop with a deadline), or use t.mock.timers.',
}

const DOUBLE_CAST = /\bas unknown as\b/g

export const doubleCasts: Ratchet = {
  name: 'double-casts',
  baseline: 'scripts/ratchets/double-casts.txt',
  collect({ files }) {
    const out: Counts = new Map()
    for (const [path, text] of files) {
      if (!isCode(path) || isTest(path) || path.startsWith('scripts/ratchets/')) continue
      const n = text.match(DOUBLE_CAST)?.length ?? 0
      if (n > 0) out.set(path, n)
    }
    return out
  },
  fix: "A new 'as unknown as' appeared. It turns the type checker off for that value. Check the value's shape with a small function that returns the type, or give the parameter the type it really takes.",
}

const usesOf = (hook: string): RegExp => new RegExp(`\\b${hook}\\b(?!\\s*[,}])`, 'g')

const INSTEAD = `Use what fits:
- State that follows a prop or loaded data: work it out while rendering, put key={id} on the component, or call useAdjust.
- A store outside the component: changes(), which gives it tell and useChanges.
- A listener, timer, observer, subscription or request: useSync, which returns the cleanup, or null when there is nothing to undo.
- Focus, scrolling or measuring an element before it is drawn: useDom.
- Something the user did: the event handler.
All but the last are in desktop/src/renderer/effects.ts.`

export const effects: Ratchet = {
  name: 'effects',
  baseline: 'scripts/ratchets/effects.txt',
  collect: ctx => countIn(ctx.files, usesOf('useEffect')),
  fix: `A direct useEffect appeared in the desktop app. ${INSTEAD}`,
}

export const layoutEffects: Ratchet = {
  name: 'layout-effects',
  baseline: 'scripts/ratchets/layout-effects.txt',
  collect: ctx => countIn(ctx.files, usesOf('use(?:Layout|Insertion)Effect')),
  fix: `A direct useLayoutEffect appeared in the desktop app. It isn't a way around the useEffect check. ${INSTEAD}`,
}

export const RATCHETS = [fileSize, suppressions, comments, unusedExports, inlineStyles, rawLooks, droppedErrors, fixedWaits, doubleCasts, effects, layoutEffects]

export function parseBaseline(text: string): Counts {
  const out: Counts = new Map()
  for (const line of text.split('\n')) {
    const m = /^(.+) (\d+)$/.exec(line.trim())
    if (m) out.set(m[1]!, Number(m[2]))
  }
  return out
}

export function formatBaseline(counts: Counts): string {
  return [...counts]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, n]) => `${path} ${n}\n`)
    .join('')
}

export function compare(current: Counts, baseline: Counts): Diff {
  const diff: Diff = { added: [], grown: [], stale: [] }
  for (const [path, n] of current) {
    const was = baseline.get(path)
    if (was === undefined) diff.added.push([path, n])
    else if (n > was) diff.grown.push([path, was, n])
  }
  for (const [path, was] of baseline) {
    const n = current.get(path) ?? 0
    if (n < was) diff.stale.push([path, was, n])
  }
  return diff
}

export function prune(current: Counts, baseline: Counts): Counts {
  const out: Counts = new Map()
  for (const [path, was] of baseline) {
    const n = current.get(path)
    if (n !== undefined) out.set(path, Math.min(n, was))
  }
  return out
}

export function failed(diff: Diff): boolean {
  return diff.added.length + diff.grown.length + diff.stale.length > 0
}

export function report(ratchet: Ratchet, diff: Diff): string[] {
  const lines: string[] = []
  for (const [path, n] of diff.added) lines.push(`${ratchet.name}: ${path} is new to the baseline (${n})`)
  for (const [path, was, n] of diff.grown) lines.push(`${ratchet.name}: ${path} grew from ${was} to ${n}`)
  for (const [path, was, n] of diff.stale) lines.push(`${ratchet.name}: ${path} shrank from ${was} to ${n}, so the baseline can tighten`)
  if (diff.added.length + diff.grown.length > 0) lines.push(ratchet.fix)
  if (diff.stale.length > 0) lines.push('Run npm run ratchets -- --prune to tighten the baseline, and commit it.')
  return lines
}
