import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ROOT } from '../files.ts'
import { copies, type Copy, countCopiedLines, describeCopies } from './copies.ts'
import { compare, type Context, report, worseFiles } from './ratchets.ts'

const copy = (first: [string, number, number], second: [string, number, number]): Copy => {
  const [firstFile, secondFile] = [first, second].map(([name, start, end]) => ({ name, start, end }))
  return { firstFile: firstFile!, secondFile: secondFile!, tokens: 60 }
}

const block = (name: string, lines: number): string =>
  [`export function ${name}(items: number[]): number {`, '  let total = 0', ...Array.from({ length: lines }, (_, i) => `  if (items[${i}] > ${i * 7}) total += items[${i}] * ${name}Rate(${i})`), '  return total', '}'].join('\n')

function project(t: TestContext, own: Record<string, string>): Context {
  const files = { ...own, 'install/apart.ts': block('apart', 1) }
  const dir = mkdtempSync(join(tmpdir(), 'copies-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true })
    writeFileSync(join(dir, path), `${text}\n`)
  }
  const tool = async (bin: string, args: string[]): Promise<string> => {
    const r = spawnSync(join(ROOT, 'node_modules', '.bin', bin), args, { cwd: dir, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  return { files: new Map(Object.entries(files)), tool }
}

test('a line in several copies counts once', () => {
  const found = [copy(['a.ts', 1, 10], ['b.ts', 21, 30]), copy(['a.ts', 6, 12], ['c.ts', 1, 7])]
  assert.deepEqual(countCopiedLines(found), new Map([['a.ts', 12], ['b.ts', 10], ['c.ts', 7]]))
})

test('every copy in a failing file is named, those between two failing files first', () => {
  const old = copy(['a.ts', 1, 10], ['b.ts', 21, 30])
  const within = copy(['a.ts', 60, 69], ['a.ts', 80, 89])
  const added = copy(['a.ts', 40, 50], ['new.ts', 1, 11])
  const apart = copy(['x.ts', 1, 10], ['y.ts', 1, 10])
  assert.deepEqual(describeCopies([old, within, added, apart], ['a.ts', 'new.ts']), ['a.ts:40-50 is the same code as new.ts:1-11', 'a.ts:1-10 is the same code as b.ts:21-30', 'a.ts:60-69 is the same code as a.ts:80-89'])
})

test('a file with an old copy inside itself still names the place a new copy came from', async t => {
  const twice = `${block('price', 8)}\nconst between = 1\n${block('price', 8)}`
  const files = { 'backend/a.ts': twice, 'backend/b.ts': block('weight', 8), 'backend/c.ts': block('weight', 8) }
  const baseline = await copies.collect(project(t, files))
  const more = project(t, { ...files, 'backend/a.ts': `${twice}\nconst after = 1\n${block('weight', 8)}` })
  const diff = compare(await copies.collect(more), baseline)
  assert.deepEqual(worseFiles(diff), ['backend/a.ts'])
  const places = (await copies.places?.(more, worseFiles(diff))) ?? []
  assert.ok(places.some(place => place.includes('backend/a.ts:') && /backend\/[bc]\.ts:/.test(place)), places.join('\n'))
})

test('a copy between a script and a typed file is found', async t => {
  const ctx = project(t, { 'theme/a.mjs': block('price', 8).replaceAll(/: number(\[\])?/g, ''), 'backend/b.ts': block('price', 8) })
  assert.deepEqual([...(await copies.collect(ctx)).keys()].sort(), ['backend/b.ts', 'theme/a.mjs'])
})

test('two files with the same imports and nothing else in common pass', async t => {
  const imports = ["import { execFile } from 'node:child_process'", "import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'", "import { homedir, tmpdir } from 'node:os'", "import { dirname, join } from 'node:path'", "import {\n  type Log,\n  warnOnce,\n} from '../core/log.ts'", "import { readJson, writeJson } from '../core/json.ts'"].join('\n')
  const ctx = project(t, { 'backend/a.ts': `${imports}\n${block('price', 8)}`, 'backend/b.ts': `${imports}\nexport const other = () => existsSync('x')` })
  assert.deepEqual(await copies.collect(ctx), new Map())
})

test('a copy pasted into another file fails, names both places and says what to do', async t => {
  const ctx = project(t, { 'backend/a.ts': block('price', 8), 'desktop/src/renderer/b.tsx': `const before = 1\n${block('price', 8)}`, 'backend/other.ts': block('weight', 8) })
  const diff = compare(await copies.collect(ctx), new Map())
  assert.deepEqual(worseFiles(diff).sort(), ['backend/a.ts', 'desktop/src/renderer/b.tsx'])
  const said = report(copies, diff, await copies.places?.(ctx, worseFiles(diff)))
  assert.ok(said.some(line => /backend\/a\.ts:1-\d+ is the same code as desktop\/src\/renderer\/b\.tsx:2-\d+|desktop\/src\/renderer\/b\.tsx:2-\d+ is the same code as backend\/a\.ts:1-\d+/.test(line)), said.join('\n'))
  assert.ok(said.includes(copies.fix))
})

test('a block marked as fine to repeat passes, and a new copy lower in that file still fails', async t => {
  const marked = `// jscpd:ignore-start: each price changes on its own\n${block('price', 8)}\n// jscpd:ignore-end`
  const files = { 'backend/a.ts': `${block('price', 8)}\nconst between = 1\n${block('weight', 8)}`, 'backend/b.ts': marked }
  assert.deepEqual(await copies.collect(project(t, files)), new Map())
  const more = await copies.collect(project(t, { ...files, 'backend/b.ts': `${marked}\nconst after = 1\n${block('weight', 8)}` }))
  assert.deepEqual([...more.keys()].sort(), ['backend/a.ts', 'backend/b.ts'])
})

test('a path jscpd shortened stops the check, so no copy is missed', async t => {
  const ctx = project(t, { 'backend/a.ts': block('price', 8), 'backend/b.ts': block('price', 8) })
  ctx.files.delete('install/apart.ts')
  await assert.rejects(async () => copies.collect(ctx), /not a path from the repo's top folder/)
})

test('a copy pasted lower in the same file fails too', async t => {
  const ctx = project(t, { 'backend/a.ts': `${block('price', 8)}\nconst between = 1\n${block('price', 8)}` })
  assert.deepEqual(worseFiles(compare(await copies.collect(ctx), new Map())), ['backend/a.ts'])
})

test('a grandfathered copy passes until a third place copies it', async t => {
  const files = { 'backend/a.ts': block('price', 8), 'backend/b.ts': block('price', 8) }
  const baseline = await copies.collect(project(t, files))
  const more = project(t, { ...files, 'backend/c.ts': block('price', 8) })
  const diff = compare(await copies.collect(more), baseline)
  assert.deepEqual(worseFiles(diff), ['backend/c.ts'])
  const places = (await copies.places?.(more, worseFiles(diff))) ?? []
  assert.ok(places.length > 0 && places.every(place => place.includes('backend/c.ts:')), places.join('\n'))
})

test('two tests may share a short setup, but not a long one, and code may not share it with a test', async t => {
  const found = async (first: string, second: string, lines: number) =>
    [...(await copies.collect(project(t, { [first]: block('price', lines), [second]: block('price', lines) }))).keys()].sort()
  assert.deepEqual(await found('backend/a.test.ts', 'backend/b.test.ts', 3), [])
  assert.deepEqual(await found('backend/a.test.ts', 'backend/b.test.ts', 12), ['backend/a.test.ts', 'backend/b.test.ts'])
  assert.deepEqual(await found('backend/a.ts', 'backend/b.test.ts', 3), ['backend/a.ts', 'backend/b.test.ts'])
})
