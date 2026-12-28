import { stripTypeScriptTypes } from 'node:module'

export type Mutant = { file: string; at: number; line: number; lastLine: number; kind: string; was: string; now: string; place: string; code: string }

type Span = { byteOffset: { start: number; end: number }; start: { line: number }; end: { line: number } }
export type Match = { file: string; ruleId: string; text: string; range: Span; metaVariables?: { single?: Record<string, { text: string; range: Span } | undefined> } }

const SWAPS: Record<string, string> = {
  '&&': '||', '||': '&&', '===': '!==', '!==': '===', '<': '<=', '<=': '<', '>': '>=', '>=': '>', '+': '-', '-': '+', '+=': '-=', '-=': '+=', some: 'every', every: 'some',
}
const swapRule = (op: string): object => ({ id: op, language: 'tsx', rule: { pattern: `$A ${op} $B` } })
const LOG_CALL = '^((LOG|log)\\.(debug|info|warn|error)|warnOnce)\\('
const UNLIKE_A_SWAP = { not: { any: ['===', '!==', '<', '<=', '>', '>='].map(op => ({ pattern: `$X ${op} $Y` })).concat({ pattern: '!$X' }) } }
const LITERAL = '^(undefined|null|true|false)$'

export const RULES: string = [
  ...['&&', '||', '===', '!==', '<', '<=', '>', '>='].map(swapRule),
  ...['+', '-', '+=', '-='].map(op => ({ id: op, language: 'tsx', constraints: { B: { kind: 'number' } }, rule: { pattern: `$A ${op} $B` } })),
  ...['??', 'drop-left'].map(id => ({ id, language: 'tsx', rule: { pattern: '$A ?? $B' } })),
  ...['some', 'every'].map(id => ({ id, language: 'tsx', rule: { kind: 'property_identifier', regex: `^${id}$`, inside: { kind: 'member_expression', inside: { kind: 'call_expression' } } } })),
  ...['true', 'false'].map(id => ({ id, language: 'tsx', rule: { kind: id, not: { inside: { kind: 'literal_type' } } } })),
  { id: 'negate', language: 'tsx', constraints: { A: UNLIKE_A_SWAP }, rule: { any: ['if_statement', 'while_statement'].map(kind => ({ kind, has: { field: 'condition', pattern: '($A)' } })) } },
  { id: 'negate-ternary', language: 'tsx', constraints: { A: UNLIKE_A_SWAP }, rule: { pattern: '$A ? $B : $C' } },
  { id: 'drop-not', language: 'tsx', rule: { pattern: '!$A' } },
  { id: 'drop-call', language: 'tsx', rule: { kind: 'expression_statement', has: { any: [{ kind: 'call_expression' }, { kind: 'await_expression' }] }, not: { regex: LOG_CALL } } },
  { id: 'return', language: 'tsx', constraints: { A: { not: { regex: LITERAL } } }, rule: { pattern: 'return $A' } },
  { id: 'return-arrow', language: 'tsx', constraints: { A: { not: { regex: LITERAL } } }, rule: { kind: 'arrow_function', inside: { kind: 'variable_declarator' }, has: { field: 'body', pattern: '$A', not: { kind: 'statement_block' } } } },
  { id: 'logged', language: 'tsx', rule: { kind: 'call_expression', regex: LOG_CALL } },
]
  .map(rule => JSON.stringify(rule))
  .join('\n---\n')

type Change = { kind: string; start: number; end: number; text: string }

function changeOf(m: Match, code: Buffer): Change | null {
  const { start, end } = m.range.byteOffset
  const a = m.metaVariables?.single?.A
  const b = m.metaVariables?.single?.B
  const whole = (text: string): Change => ({ kind: m.ruleId, start, end, text })
  if (m.ruleId === 'true') return whole('false')
  if (m.ruleId === 'false') return whole('true')
  if (m.ruleId === 'drop-call') return whole(';')
  if (m.ruleId === 'return') return whole('return undefined')
  if (m.ruleId === 'some' || m.ruleId === 'every') return whole(SWAPS[m.ruleId] ?? '')
  if (!a) return null
  const inner = a.range.byteOffset
  if (m.ruleId === 'drop-not') return whole(a.text)
  if (m.ruleId === 'return-arrow') return { kind: 'return', ...inner, text: 'undefined' }
  if (m.ruleId === 'negate' || m.ruleId === 'negate-ternary') return { kind: 'negate', ...inner, text: `!(${a.text})` }
  if (m.ruleId === '??') return whole(`(${[a.text, b?.text ?? ''].map(side => (side.includes('??') ? `(${side})` : side)).join(' && ')})`)
  if (m.ruleId === 'drop-left') return whole(b?.text ?? '')
  const swap = SWAPS[m.ruleId]
  if (!b || swap === undefined) return null
  const between = { start: inner.end, end: b.range.byteOffset.start }
  return { kind: m.ruleId, ...between, text: code.subarray(between.start, between.end).toString().replace(m.ruleId, () => swap) }
}

const OWNER = /^(?:export )?(?:async )?(?:function\*? |const |class )(\w+)|^ {2}(?!if\b|for\b|while\b|switch\b)(\w+)\(.*\{$/

function placeOf(lines: readonly string[], at: number): string {
  const owner = lines.slice(0, at + 1).findLast(line => OWNER.test(line)) ?? ''
  const [, outer, method] = OWNER.exec(owner) ?? []
  return `${outer ?? method ?? 'top'}, after ${(lines[at - 1] ?? '').trim()}`
}

function mutantOf(file: string, before: Buffer, change: Change): Mutant {
  const code = Buffer.concat([before.subarray(0, change.start), Buffer.from(change.text), before.subarray(change.end)]).toString()
  const old = before.toString().split('\n')
  const lines = code.split('\n')
  const at = lines.findIndex((line, i) => line !== old[i])
  const lastLine = before.subarray(0, change.end).toString().split('\n').length
  return { file, at: before.subarray(0, change.start).toString().length, line: at + 1, lastLine, kind: change.kind, was: (old[at] ?? '').trim(), now: (lines[at] ?? '').trim(), place: placeOf(old, at), code }
}

function mustParse({ file, line, was, now, code }: Mutant): void {
  try {
    stripTypeScriptTypes(code)
  } catch (err) {
    throw new Error(`A break is no TypeScript, so any test would catch it. Fix its rule in scripts/mutation/mutants.ts: ${file}:${line} ${was} => ${now}`, { cause: err })
  }
}

export const inOrder = (a: Mutant, b: Mutant): number => (a.file === b.file ? a.at - b.at || (a.now < b.now ? -1 : 1) : a.file < b.file ? -1 : 1)

export function mutantsOf(files: ReadonlyMap<string, string>, matches: readonly Match[]): Mutant[] {
  const logged = matches.filter(m => m.ruleId === 'logged')
  const inLog = (m: Match): boolean =>
    logged.some(l => l.file === m.file && l.range.byteOffset.start <= m.range.byteOffset.start && m.range.byteOffset.end <= l.range.byteOffset.end)
  const out = new Map<string, Mutant>()
  for (const m of matches) {
    const text = files.get(m.file)
    if (text === undefined || inLog(m)) continue
    const before = Buffer.from(text)
    const change = changeOf(m, before)
    if (!change) continue
    const mutant = mutantOf(m.file, before, change)
    if (mutant.line === 0) continue
    mustParse(mutant)
    out.set(`${m.file}\0${mutant.code}`, mutant)
  }
  return [...out.values()].sort(inOrder)
}

export type Lines = ReadonlyMap<string, readonly (readonly [number, number])[]>

export function linesIn(diff: string): Lines {
  const out = new Map<string, [number, number][]>()
  let file = ''
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) file = line.slice(4).replace(/^b\//, '')
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk) continue
    const first = Number(hunk[1])
    const count = Number(hunk[2] ?? 1)
    if (count > 0) out.set(file, [...(out.get(file) ?? []), [first, first + count - 1]])
  }
  return out
}

export const onLines = (mutants: readonly Mutant[], lines: Lines): Mutant[] =>
  mutants.filter(m => (lines.get(m.file) ?? []).some(([first, last]) => m.line <= last && m.lastLine >= first))
