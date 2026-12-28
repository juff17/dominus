import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type Context, type Counts, isCode, isTest, type Ratchet } from './ratchets.ts'

type Side = { name: string; start: number; end: number }
export type Copy = { firstFile: Side; secondFile: Side; tokens: number }

const MIN_LINES = 5
const MIN_TOKENS = 50
const MIN_TOKENS_BETWEEN_TESTS = 100

const IMPORTS = String.raw`import\s[\w$*\s\x2c{}]*['"][^'"]+['"]`

const sides = (copy: Copy): Side[] => [copy.firstFile, copy.secondFile]

export function countCopiedLines(copies: Copy[]): Counts {
  const lines = new Map<string, Set<number>>()
  for (const { name, start, end } of copies.flatMap(sides)) {
    const seen = lines.get(name) ?? new Set()
    lines.set(name, seen)
    for (let line = start; line <= end; line++) seen.add(line)
  }
  return new Map([...lines].map(([name, seen]) => [name, seen.size]))
}

export function describeCopies(copies: Copy[], failing: string[]): string[] {
  const spread = (copy: Copy): number => new Set(sides(copy).map(side => side.name).filter(name => failing.includes(name))).size
  const at = ({ name, start, end }: Side): string => `${name}:${start}-${end}`
  return copies
    .filter(copy => spread(copy) > 0)
    .sort((a, b) => spread(b) - spread(a))
    .map(copy => `${at(copy.firstFile)} is the same code as ${at(copy.secondFile)}`)
}

const isLongEnough = (copy: Copy): boolean =>
  sides(copy).every(side => side.end - side.start + 1 >= MIN_LINES) && (copy.tokens >= MIN_TOKENS_BETWEEN_TESTS || !sides(copy).every(side => isTest(side.name)))

const isTyped = (side: Side): boolean => /\.[mc]?tsx?$/.test(side.name)
const mixesTypedAndNot = (copy: Copy): boolean => isTyped(copy.firstFile) !== isTyped(copy.secondFile)

async function runJscpd({ files, tool }: Context, together: string): Promise<Copy[]> {
  const out = mkdtempSync(join(tmpdir(), 'dominus-copies-'))
  try {
    const code = [...files.keys()].filter(isCode)
    await tool('jscpd', ['--min-lines', `${MIN_LINES}`, '--min-tokens', `${MIN_TOKENS}`, '--ignore-pattern', IMPORTS, '--cross-formats', together, '--reporters', 'json', '--output', out, '--silent', ...code])
    const { duplicates } = JSON.parse(readFileSync(join(out, 'jscpd-report.json'), 'utf8')) as { duplicates: Copy[] }
    const strange = duplicates.flatMap(sides).find(side => !files.has(side.name))
    if (strange) throw new Error(`jscpd named ${strange.name}, which is not a path from the repo's top folder. It shortens paths when every file it gets is in one folder.`)
    return duplicates.filter(isLongEnough)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

async function findCopies(ctx: Context): Promise<Copy[]> {
  const [withTypes, withoutTypes] = await Promise.all([runJscpd(ctx, 'typescript,tsx'), runJscpd(ctx, 'js-ts')])
  return [...withTypes, ...withoutTypes.filter(mixesTypedAndNot)]
}

const found = new WeakMap<Context, Promise<Copy[]>>()
function copiesIn(ctx: Context): Promise<Copy[]> {
  const copies = found.get(ctx) ?? findCopies(ctx)
  found.set(ctx, copies)
  return copies
}

export const copies: Ratchet = {
  name: 'copies',
  baseline: 'scripts/ratchets/copies.txt',
  collect: async ctx => countCopiedLines(await copiesIn(ctx)),
  places: async (ctx, failing) => describeCopies(await copiesIn(ctx), failing),
  fix: `Code was copied: at least ${MIN_LINES} lines and ${MIN_TOKENS} tokens (${MIN_TOKENS_BETWEEN_TESTS} between two tests) that match another place, imports aside. Older copies in the same files may be listed too. If both places should always change together, keep one copy, export it, and import it in the other place. If neither file may import the other, move it to a module both may import, such as one in backend/core or tests/fixtures. If they only look alike and should change separately, don't force a shared helper: put // jscpd:ignore-start: and the reason above one of them, and // jscpd:ignore-end below it. The count is each file's copied lines.`,
}
