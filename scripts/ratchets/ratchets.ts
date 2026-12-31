import { sameTypes } from './same-types.ts'

export type Counts = Map<string, number>

export type Context = {
  files: Map<string, string>
  tool: (bin: string, args: string[]) => Promise<string>
}

export type Ratchet = {
  name: string
  baseline: string
  collect: (ctx: Context) => Counts | Promise<Counts>
  places?: (ctx: Context, failing: string[]) => Promise<string[]>
  fix: string
}

export type Diff = {
  added: [string, number][]
  grown: [string, number, number][]
  stale: [string, number, number][]
}

const CODE = /\.(ts|tsx|mts|cts|mjs|cjs|js|sh|py)$/

const SOURCE_BUDGET = 500
const TEST_BUDGET = 800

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
  /jscpd:ignore-start\b/,
  /\bshellcheck\s+disable=/,
  /(eslint|oxlint)-disable/,
  /#\s*noqa\b/,
  /#\s*type:\s*ignore\b/,
  /\bpyright:\s*ignore\b/,
]

const MARKABLE = ['await-in-loop', 'fixed-wait', 'no-unawaited-async-map']
const MARK = new RegExp(`^\\s*// ast-grep-ignore: (${MARKABLE.join('|')})$`)
const reachesTooFar = (line: string, next: string | undefined): boolean => line.includes('ast-grep-ignore') && !(MARK.test(line) && next?.trim())

export function countSuppressions(text: string): number {
  return text.split('\n').filter((l, i, all) => SUPPRESSIONS.some(re => re.test(l)) || reachesTooFar(l, all[i + 1])).length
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
      if (!isCode(path) || /^scripts\/(ratchets|ast-grep)\//.test(path)) continue
      const n = countSuppressions(text)
      if (n > 0) out.set(path, n)
    }
    return out
  },
  fix: `A new biome-ignore, shellcheck disable, noqa, ast-grep-ignore or jscpd:ignore-start appeared. Fix the code the rule flags instead of silencing it. Only ${MARKABLE.join(', ')} may be marked, with // ast-grep-ignore: and one rule, alone on the line right above the code it is for. A jscpd:ignore-start may stay when the two places really should change separately: raise the count in scripts/ratchets/suppressions.txt, and say why in the PR.`,
}

export function countMatches(json: string, tracked: Map<string, string>, ruleId: string): Counts {
  const out: Counts = new Map()
  for (const m of JSON.parse(json || '[]') as { file: string; ruleId: string }[]) {
    if (m.ruleId !== ruleId) continue
    const path = m.file.replace(/^\.\//, '')
    if (tracked.has(path)) out.set(path, (out.get(path) ?? 0) + 1)
  }
  return out
}

export function countUnusedExports(json: string): Counts {
  const out: Counts = new Map()
  const report = JSON.parse(json) as { issues: { file: string; files?: unknown[]; exports?: unknown[]; types?: unknown[] }[] }
  for (const issue of report.issues) {
    const n = (issue.files?.length ?? 0) + (issue.exports?.length ?? 0) + (issue.types?.length ?? 0)
    if (n > 0) out.set(issue.file, n)
  }
  return out
}

export const COUNTED = { Comment: 'code-comment', DroppedError: 'dropped-error', FallbackValue: 'fallback-value', FixedWait: 'fixed-wait', AwaitInLoop: 'await-in-loop', NonNull: 'non-null', TypeField: 'type-field' } as const

const allowed = (ruleId: string, when: string): string => `When ${when}, put // ast-grep-ignore: ${ruleId} on the line above.`

const counted = (ruleId: (typeof COUNTED)[keyof typeof COUNTED], count = countMatches) => async (ctx: Context): Promise<Counts> =>
  count(await ctx.tool('ast-grep', ['scan', '-c', 'sgconfig-counted.yml', '--json=compact', '.']), ctx.files, ruleId)

const comments: Ratchet = {
  name: 'comments',
  baseline: 'scripts/ratchets/comments.txt',
  collect: counted(COUNTED.Comment),
  fix: 'A code comment appeared. Dominus code carries no comments: name things so the code explains itself, and put a rule the code cannot show in docs/constraints.md. Lint and type directives are fine, and jscpd:ignore-start is when a reason follows it: // jscpd:ignore-start: why the two change separately.',
}

const KNIP = ['--no-progress', '--no-exit-code', '--reporter', 'json']

const unusedExports: Ratchet = {
  name: 'unused-exports',
  baseline: 'scripts/ratchets/unused-exports.txt',
  collect: async ctx => countUnusedExports(await ctx.tool('knip', [...KNIP, '--include', 'exports,types'])),
  fix: 'An export nothing imports appeared. Drop the export keyword, or delete the code if nothing uses it.',
}

const testOnlyExports: Ratchet = {
  name: 'test-only-exports',
  baseline: 'scripts/ratchets/test-only-exports.txt',
  collect: async ctx => countUnusedExports(await ctx.tool('knip', [...KNIP, '-c', 'scripts/ratchets/knip-shipped.ts', '--include', 'files,exports,types'])),
  fix: 'Only tests use this export or file, so the app no longer needs it. Delete it and test the code that replaced it. If the tests need it as a helper, move it into a test file.',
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
  fix: 'A new inline style appeared in the desktop app. Use a class from desktop/src/renderer/styles or a part from parts.tsx, so the same thing looks the same on every page.',
}

const RAW_LOOK = /#[0-9a-f]{6}\b|\brgba?\(|(?:font-size|border-radius): *\d+(?:\.\d+)?px|(?:fontSize|borderRadius): *[1-9]/gi

export const rawLooks: Ratchet = {
  name: 'raw-looks',
  baseline: 'scripts/ratchets/raw-looks.txt',
  collect: ctx => countIn(ctx.files, RAW_LOOK),
  fix: 'A color, text size or corner was typed by hand in the desktop app. Use a variable from theme/app.json, such as var(--accent), var(--text-sm) or var(--radius-md). docs/design.md lists them.',
}

const HAND_MADE = /class=(?:"|\{[^}]*?[`'"])(?:[^"'`]*[\s}])?(?:b|badge|icon-btn|pill|tag|banner|glyph|side-row|tabs?)(?=["'\s$`])|role=(?:["']|\{[^}]*?[`'"])tab(?:list)?[`'"]/g
const PARTS = /\/(?:button|icons|parts)\.tsx$/

export const handMade: Ratchet = {
  name: 'hand-made',
  baseline: 'scripts/ratchets/hand-made.txt',
  collect: ctx => countIn(new Map([...ctx.files].filter(([path]) => !PARTS.test(path))), HAND_MADE),
  fix: 'A button, badge, icon, banner, tab bar or list row was built by hand in the desktop app. Use Button or IconButton from button.tsx, Glyph from icons.tsx, or Badge, Pill, Tag, Banner, Tabs, Row or RowBox from parts.tsx, so a change to one changes them all.',
}

const CLASS = /\.([a-zA-Z][\w-]*)/g
const NOT_OURS = /^(?:hljs|xterm)|_$/

export const unusedStyles: Ratchet = {
  name: 'unused-styles',
  baseline: 'scripts/ratchets/unused-styles.txt',
  collect({ files }) {
    const styled = [...files].filter(([path]) => isStyled(path))
    const code = styled.filter(([path]) => !path.endsWith('.css')).map(([, text]) => text).join('\n')
    const names = new Set(code.match(/[a-zA-Z][\w-]*/g))
    const isUsed = (name: string) => names.has(name) || code.includes(`${name.replace(/(?:(?<=-)\w+|\d+)$/, '')}\${`)
    const out: Counts = new Map()
    for (const [path, text] of styled) {
      if (!path.endsWith('.css')) continue
      const own = new Set([...text.replace(/url\([^)]*\)/g, '').matchAll(CLASS)].flatMap(m => m[1] ?? []))
      const n = [...own].filter(name => !NOT_OURS.test(name) && !isUsed(name)).length
      if (n > 0) out.set(path, n)
    }
    return out
  },
  fix: 'A class in desktop/src/renderer/styles is used by no component. Delete its rule, so the styles hold only what the app draws.',
}

const droppedErrors: Ratchet = {
  name: 'dropped-errors',
  baseline: 'scripts/ratchets/dropped-errors.txt',
  collect: counted(COUNTED.DroppedError),
  fix: "A catch throws its error away, or names it and never uses it. Name it (catch (err)) and show it to the user, rethrow it, or log it: warnOnce(log, 'what failed', err, { path }) from backend/core/log.ts stays quiet about a missing file and says the rest once.",
}

const fallbackValues: Ratchet = {
  name: 'fallback-values',
  baseline: 'scripts/ratchets/fallback-values.txt',
  collect: counted(COUNTED.FallbackValue),
  fix: "A catch, or a check such as if (!r.ok), returns an empty value, so a failure looks the same as nothing found. Return a failure the caller has to handle, or rethrow. If empty is right for one expected error, check for it and rethrow the rest: if (errCode(err) === 'ENOENT') return [], then throw err.",
}

const fixedWaits: Ratchet = {
  name: 'fixed-waits',
  baseline: 'scripts/ratchets/fixed-waits.txt',
  collect: counted(COUNTED.FixedWait),
  fix: `Code waits a fixed time. Too short, it fails on a busy machine, and a check that nothing happened passes before anything could. Wait for the thing itself: an event, a promise, or a loop with a deadline. In a test, use t.mock.timers, or show that something stays true with stays() from tests/stays.ts. ${allowed(COUNTED.FixedWait, 'the delay itself is the point')}`,
}

const awaitsInLoops: Ratchet = {
  name: 'awaits-in-loops',
  baseline: 'scripts/ratchets/awaits-in-loops.txt',
  collect: counted(COUNTED.AwaitInLoop),
  fix: `An await inside a loop appeared, so the steps run one at a time. Run them together with await Promise.all(items.map(async item => ...)). ${allowed(COUNTED.AwaitInLoop, 'the order or a rate limit matters, or the loop polls')}`,
}

const copiedTypes: Ratchet = {
  name: 'same-types',
  baseline: 'scripts/ratchets/same-types.txt',
  collect: counted(COUNTED.TypeField, sameTypes),
  fix: `Two types have the same fields, whatever their names or order. If a field's type is itself a name, check first that both sides mean the same type. Then keep one, export it and bring it in with import type. Between backend/ and the desktop app, keep the one in backend/. If that import breaks the desktop type check, move the type to a small file of its own. When the two only match by chance, or can't share a type, add a line to scripts/ratchets/same-types.txt, such as: a.ts Row = b.ts Line 1`,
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

const nonNulls: Ratchet = {
  name: 'non-nulls',
  baseline: 'scripts/ratchets/non-nulls.txt',
  collect: counted(COUNTED.NonNull),
  fix: "A new x! appeared. It tells the type checker the value is there, and the code crashes when it isn't. Handle the missing case: return early, give a default with ??, or throw an error that says what is missing. Tests may use it.",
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

export const RATCHETS = [fileSize, suppressions, comments, unusedExports, testOnlyExports, inlineStyles, rawLooks, handMade, unusedStyles, droppedErrors, fallbackValues, fixedWaits, awaitsInLoops, copiedTypes, doubleCasts, nonNulls, effects, layoutEffects]

export const worseFiles = (diff: Diff): string[] => [...diff.added, ...diff.grown].map(([path]) => path)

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

export function report(ratchet: Ratchet, diff: Diff, places: string[] = []): string[] {
  const lines: string[] = []
  for (const [path, n] of diff.added) lines.push(`${ratchet.name}: ${path} is new to the baseline (${n})`)
  for (const [path, was, n] of diff.grown) lines.push(`${ratchet.name}: ${path} grew from ${was} to ${n}`)
  for (const [path, was, n] of diff.stale) lines.push(`${ratchet.name}: ${path} shrank from ${was} to ${n}, so the baseline can tighten`)
  for (const place of places) lines.push(`${ratchet.name}: ${place}`)
  if (diff.added.length + diff.grown.length > 0) lines.push(ratchet.fix)
  if (diff.stale.length > 0) lines.push('Run npm run ratchets -- --prune to tighten the baseline, and commit it.')
  return lines
}
