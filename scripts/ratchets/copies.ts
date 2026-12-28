import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type Context, type Counts, isCode, isTest, type Ratchet } from './ratchets.ts'

type Side = { name: string; start: number; end: number }
export type Copy = { firstFile: Side; secondFile: Side; tokens: number }

const MIN_LINES = 5
const MIN_TOKENS = 50
const MIN_TOKENS_BETWEEN_TESTS = 100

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
  const isFailing = (side: Side): boolean => failing.includes(side.name)
  const said = failing.flatMap(path => {
    const here = copies.filter(copy => sides(copy).some(side => side.name === path))
    const between = here.filter(copy => sides(copy).every(isFailing))
    return between.length > 0 ? between : here
  })
  const at = ({ name, start, end }: Side): string => `${name}:${start}-${end}`
  return [...new Set(said)].map(copy => `${at(copy.firstFile)} is the same code as ${at(copy.secondFile)}`)
}

async function findCopies({ files, tool }: Context): Promise<Copy[]> {
  const out = mkdtempSync(join(tmpdir(), 'dominus-copies-'))
  try {
    const code = [...files.keys()].filter(isCode)
    await tool('jscpd', ['--min-lines', `${MIN_LINES}`, '--min-tokens', `${MIN_TOKENS}`, '--cross-formats', 'typescript,tsx', '--reporters', 'json', '--output', out, '--silent', ...code])
    const { duplicates } = JSON.parse(readFileSync(join(out, 'jscpd-report.json'), 'utf8')) as { duplicates: Copy[] }
    const strange = duplicates.flatMap(sides).find(side => !files.has(side.name))
    if (strange) throw new Error(`jscpd named ${strange.name}, which is not a path from the repo's top folder. It shortens paths when every file it gets is in one folder.`)
    return duplicates.filter(copy => copy.tokens >= MIN_TOKENS_BETWEEN_TESTS || !sides(copy).every(side => isTest(side.name)))
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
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
  fix: `Code was copied: ${MIN_LINES} lines or more that match another place. Keep one copy, export it, and import it in the other place. If neither file may import the other, move it to a module both may import, such as one in backend/core or tests/fixtures. The count is each file's copied lines.`,
}
