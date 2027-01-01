import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { ROOT } from '../files.ts'
import {
  budgetFor,
  compare,
  type Context,
  countLines,
  countMatches,
  countUnusedExports,
  countSuppressions,
  doubleCasts,
  effects,
  failed,
  fileSize,
  formatBaseline,
  inlineStyles,
  layoutEffects,
  parseBaseline,
  prune,
  RATCHETS,
  handMade,
  rawLooks,
  unusedStyles,
  report,
  suppressions,
} from './ratchets.ts'
import { sameTypes } from './same-types.ts'

const ctx = (files: Map<string, string>): Context => ({ files, tool: async () => '' })
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n\n')

const toolIn = (dir: string): Context['tool'] => async (bin, args) => {
  const r = spawnSync(join(ROOT, 'node_modules', '.bin', bin), args.map(a => (a.endsWith('.yml') ? join(ROOT, a) : a)), { cwd: dir, encoding: 'utf8' })
  assert.equal(r.stderr, '')
  return r.stdout
}

test('countLines skips blank lines', () => {
  assert.equal(countLines('a\n\n  \nb\n'), 2)
})

test('tests get the larger budget, wherever they live', () => {
  assert.equal(budgetFor('backend/core/text.ts'), 500)
  assert.equal(budgetFor('backend/core/text.test.ts'), 1500)
  assert.equal(budgetFor('tests/e2e/world.mjs'), 1500)
  assert.equal(budgetFor('desktop/tests/harness.mjs'), 1500)
})

test('file-size flags only code files past their budget', async () => {
  const files = new Map([
    ['backend/big.ts', lines(501)],
    ['backend/ok.ts', lines(500)],
    ['backend/ok.test.ts', lines(1200)],
    ['backend/big.test.ts', lines(1501)],
    ['docs/big.md', lines(900)],
    ['types/big.d.ts', lines(900)],
  ])
  assert.deepEqual([...(await fileSize.collect(ctx(files)))], [['backend/big.ts', 501], ['backend/big.test.ts', 1501]])
})

test('suppressions counts one per line of each directive kind', () => {
  const text = [
    '// biome-ignore lint/x: why',
    '// ast-grep-ignore: no-any',
    '# shellcheck disable=SC2046',
    'x = 1  # noqa: E501',
    '// ast-grep-ignore: secret-default',
    '// jscpd:ignore-start: each forge changes its own reply',
    '// jscpd:ignore-end',
    '# shellcheck source=lib.sh',
    'plain line',
  ].join('\n')
  assert.equal(countSuppressions(text), 6)
})

test('a mark on one line is free, and one that hides more than the next line is counted', () => {
  const mark = '// ast-grep-ignore: fixed-wait'
  assert.equal(countSuppressions(`${mark}\nawait save()`), 0)
  assert.equal(countSuppressions(`  // ast-grep-ignore: no-unawaited-async-map\n  items.map(async save => save())`), 0)
  for (const hides of [`${mark}\n\nawait save()`, mark, `await save() ${mark}`, '// ast-grep-ignore\nawait save()', '// ast-grep-ignore: no-shell-string\nrun()', '// ast-grep-ignore: no-async-foreach\nrun()', `${mark}, no-shell-string\nrun()`]) assert.equal(countSuppressions(hides), 1, hides)
})

test('suppressions leaves the ratchet folder and non-code files alone', async () => {
  const files = new Map([
    ['scripts/ratchets/ratchets.ts', '// biome-ignore x'],
    ['README.md', '// biome-ignore x'],
    ['backend/a.ts', '// biome-ignore x\n// ast-grep-ignore'],
  ])
  assert.deepEqual([...(await suppressions.collect(ctx(files)))], [['backend/a.ts', 2]])
})

test('type directives are left to the no-ts-ignore lint rule, so one with a reason passes', () => {
  assert.equal(countSuppressions('// @ts-expect-error the types leave out the second argument'), 0)
})

test('the baseline round-trips, sorted by path', () => {
  const counts = new Map([
    ['b.ts', 2],
    ['a.ts', 10],
  ])
  const text = formatBaseline(counts)
  assert.equal(text, 'a.ts 10\nb.ts 2\n')
  assert.deepEqual(parseBaseline(text), new Map([['a.ts', 10], ['b.ts', 2]]))
})

test('a path with spaces parses whole', () => {
  assert.deepEqual(parseBaseline('my dir/a b.ts 7\n'), new Map([['my dir/a b.ts', 7]]))
})

test('compare tells a new entry, a grown one and a shrunk one apart', () => {
  const baseline = new Map([
    ['grew.ts', 600],
    ['shrank.ts', 600],
    ['gone.ts', 600],
    ['same.ts', 600],
  ])
  const current = new Map([
    ['grew.ts', 601],
    ['shrank.ts', 550],
    ['same.ts', 600],
    ['new.ts', 501],
  ])
  const diff = compare(current, baseline)
  assert.deepEqual(diff.added, [['new.ts', 501]])
  assert.deepEqual(diff.grown, [['grew.ts', 600, 601]])
  assert.deepEqual(diff.stale, [
    ['shrank.ts', 600, 550],
    ['gone.ts', 600, 0],
  ])
})

test('a count that grows or is new fails, and one that only drops passes', () => {
  const baseline = new Map([['a.ts', 2]])
  assert.equal(failed(compare(new Map([['a.ts', 3]]), baseline)), true)
  assert.equal(failed(compare(new Map([['a.ts', 2], ['b.ts', 1]]), baseline)), true)
  assert.equal(failed(compare(new Map([['a.ts', 1]]), baseline)), false)
  assert.equal(failed(compare(new Map(), baseline)), false)
})

test('an unchanged tree passes', () => {
  const counts = new Map([['a.ts', 600]])
  assert.equal(failed(compare(counts, new Map(counts))), false)
})

test('prune tightens and drops, but never adds or raises', () => {
  const baseline = new Map([
    ['grew.ts', 600],
    ['shrank.ts', 600],
    ['gone.ts', 600],
  ])
  const current = new Map([
    ['grew.ts', 650],
    ['shrank.ts', 550],
    ['new.ts', 501],
  ])
  const next = prune(current, baseline)
  assert.deepEqual(next, new Map([['grew.ts', 600], ['shrank.ts', 550]]))
  const left = compare(current, next)
  assert.deepEqual(left.added, [['new.ts', 501]])
  assert.deepEqual(left.grown, [['grew.ts', 600, 650]])
  assert.deepEqual(left.stale, [])
})

test('report names each problem and how to fix it', () => {
  const out = report(fileSize, { added: [['new.ts', 501]], grown: [], stale: [['old.ts', 600, 0]] })
  assert.equal(out[0], 'file-size: new.ts is new to the baseline (501)')
  assert.match(out[1]!, /old\.ts shrank from 600 to 0/)
  assert.ok(out.includes(fileSize.fix))
})

test('countMatches counts ast-grep matches per tracked file', () => {
  const json = JSON.stringify([{ file: 'a.ts', ruleId: 'x' }, { file: './a.ts', ruleId: 'x' }, { file: 'b.tsx', ruleId: 'x' }, { file: 'b.tsx', ruleId: 'other' }, { file: 'untracked.ts', ruleId: 'x' }])
  const tracked = new Map([
    ['a.ts', ''],
    ['b.tsx', ''],
  ])
  assert.deepEqual(countMatches(json, tracked, 'x'), new Map([['a.ts', 2], ['b.tsx', 1]]))
  assert.deepEqual(countMatches('[]', tracked, 'x'), new Map())
  assert.throws(() => countMatches('', tracked, 'x'), 'a tool that says nothing is no proof that nothing is there')
})

test('double casts are counted in code, not in tests', async () => {
  const files = new Map([
    ['backend/a.ts', 'const x = y as unknown as Z\nconst w = y as unknown\n'],
    ['backend/a.test.ts', 'const x = y as unknown as Z\n'],
    ['README.md', 'as unknown as'],
  ])
  assert.deepEqual(await doubleCasts.collect({ files, tool: async () => '' }), new Map([['backend/a.ts', 1]]))
})

test('countUnusedExports adds unused files, exports and types per file', () => {
  const json = JSON.stringify({
    issues: [
      { file: 'a.ts', exports: [{ name: 'x' }, { name: 'y' }], types: [{ name: 'T' }] },
      { file: 'b.ts', exports: [], types: [] },
      { file: 'd.ts', files: [{ name: 'd.ts' }] },
      { file: 'c.ts', dependencies: [{ name: 'dep' }] },
    ],
  })
  assert.deepEqual(countUnusedExports(json), new Map([['a.ts', 3], ['d.ts', 1]]))
})

test('the desktop app’s inline styles and hand-typed looks are counted, but not the theme, tests or other code', async () => {
  const at = (path: string) => `desktop/src/renderer/${path}`
  const files = new Map([
    [at('screens/board.tsx'), "<a style={{ color: 'var(--fg)' }} /><b style={{ fontSize: 12.5, borderRadius: 0 }} />"],
    [at('app.css'), '.a { color: #5FCCA9; border-radius: 8px; font-size: var(--text-sm); box-shadow: 0 0 4px rgba(0, 0, 0, .5); }'],
    [at('theme.css'), '--patina: #5fcca9;'],
    [at('screens/board.test.ts'), "'#5fcca9'"],
    ['backend/core/palette.ts', "'#5fcca9'"],
  ])
  assert.deepEqual([...(await inlineStyles.collect(ctx(files)))], [[at('screens/board.tsx'), 2]])
  assert.deepEqual([...(await rawLooks.collect(ctx(files)))], [[at('screens/board.tsx'), 1], [at('app.css'), 3]])
})

test('a part built by hand is counted, but not where the parts are made', async () => {
  const at = (path: string) => `desktop/src/renderer/${path}`
  const files = new Map([
    [at('screens/a.tsx'), '<button class="b b-main" /><button class={`icon-btn${x}`} /><span class="badge" /><div class="board" /><Button class="b-wide" /><button class={q ? \'b b-danger\' : \'b\'} /><i class="grow pill" /><i class="toggle-pill tree-glyph" />'],
    [at('button.tsx'), '<button class="b" />'],
    [at('screens/a.test.tsx'), '<button class="b" />'],
  ])
  assert.deepEqual([...(await handMade.collect(ctx(files)))], [[at('screens/a.tsx'), 5]])
})

test('a tab bar or list row built by hand is counted, by its class or its role', async () => {
  const at = (path: string) => `desktop/src/renderer/${path}`
  const files = new Map([
    [at('screens/tabs.tsx'), '<nav class="tabs log-tabs" /><button class="link tab" /><div role="tablist" /><button role="tab" /><a role={\'tab\'} /><a role={x ? \'tab\' : undefined} />'],
    [at('screens/rows.tsx'), "<button class={`link side-row line${isOn ? ' sel' : ''}`} /><div class=\"side-row\" />"],
    [at('screens/ok.tsx'), '<Tabs class="log-tabs" /><Row class="agent-row" /><div class="auto-tabs" /><div role="tabpanel" /><table class="table" />'],
    [at('parts.tsx'), '<div role="tablist" class="tabs" /><button class="side-row" />'],
  ])
  assert.deepEqual([...(await handMade.collect(ctx(files)))], [[at('screens/tabs.tsx'), 6], [at('screens/rows.tsx'), 2]])
})

test('a class no component names is counted, and one put together from parts is not', async () => {
  const at = (path: string) => `desktop/src/renderer/${path}`
  const files = new Map([
    [at('styles/a.css'), '.used, .gone { color: red; }\n.dialog.w-small .lost { width: 1.5px; background: url(x.png); }\n.hljs-title { }'],
    [at('styles/b.css'), '.used, .dot8 { }'],
    [at('a.tsx'), '<a class={`used dialog w-${size} dot${n}`} />'],
  ])
  assert.deepEqual([...(await unusedStyles.collect(ctx(files)))], [[at('styles/a.css'), 2]])
})

test('direct effects are counted by hook, so useLayoutEffect is no way around useEffect', async () => {
  const at = (path: string) => `desktop/src/renderer/${path}`
  const files = new Map([
    [at('a.tsx'), "import { useEffect, useLayoutEffect } from 'preact/hooks'\nuseEffect(() => {}, [])\nuseEffect<void>(() => {}, [])\nuseLayoutEffect(() => {}, [])"],
    [at('alias.ts'), "import { useEffect as run } from 'preact/hooks'\nconst later = useLayoutEffect\nrun(() => {})"],
    [at('named.ts'), "import * as hooks from 'preact/hooks'\nhooks.useEffect(() => {})\nuseInsertionEffect(() => {})"],
    [at('ok.tsx'), "import { useEffect } from 'preact/hooks'\nuseSync(() => null, [])\nuseDom(ref, el => el.focus(), [])"],
    [at('a.test.ts'), 'useEffect(() => {})'],
    ['desktop/src/main/a.ts', 'useEffect(() => {})'],
  ])
  assert.deepEqual([...(await effects.collect(ctx(files)))], [[at('a.tsx'), 2], [at('alias.ts'), 1], [at('named.ts'), 1]])
  assert.deepEqual([...(await layoutEffects.collect(ctx(files)))], [[at('a.tsx'), 1], [at('alias.ts'), 1], [at('named.ts'), 1]])
})

test('the effect messages name what to use instead', () => {
  for (const ratchet of [effects, layoutEffects]) for (const name of ['key=', 'useAdjust', 'changes()', 'useSync', 'useDom', 'effects.ts']) assert.ok(ratchet.fix.includes(name), `${ratchet.name} names ${name}`)
})

test('a wait of a fixed time is counted, in a test or in the app, and a poll with a way out, a limit on a wait or the next turn is not', async t => {
  const waits = [
    'await sleep(300)',
    'await sleep(POLL_MS + 300)',
    'const settled = () => sleep(300)',
    'await setTimeout(300)',
    'await page.waitForTimeout(300)',
    'await new Promise(r => setTimeout(r, 300))',
    'await new Promise(r => { setTimeout(r, 300) })',
    'const nap = ms => new Promise(r => setTimeout(r, ms))',
    'await new Promise((resolve, reject) => setTimeout(resolve, 300))',
    'await new Promise(function (r) { setTimeout(r, 300) })',
    'await new Promise(r => { setTimeout(() => r(), 300); })',
    'await setTimeout(300, null)',
    'await Promise.all([act(), sleep(300)])',
    'const p = sleep(300); await p',
    'return sleep(300)',
    'for (const x of cases) { act(x); await sleep(300) }',
    'for (let i = 12; i > 0; i--) { act(i); await sleep(150) }',
    'for (let i = 0; i < 12; i++) { list.map(x => { return x }); await sleep(150) }',
    'for (let i = 0; i < 12; i++) { act(i); await sleep(150) }',
    "while (busy()) await until('it', async () => { await sleep(300) })",
  ]
  const allowed = [
    'for (;;) { if (await isSo()) return; await sleep(20) }',
    'while (Date.now() < end) { await sleep(20) }',
    'for (let i = 0; i < 300; i++) { if (isSo()) return; await sleep(100) }',
    'for (let i = 0; i < 50 && !says.length; i++) await sleep(10)',
    'for (const end = Date.now() + 5000; !isSo(); ) { if (Date.now() > end) assert.fail(why); await new Promise(r => setTimeout(r, 5)) }',
    'const shut = await Promise.race([app.close(), sleep(15000, false)])',
    "await Promise.race([app.close(), new Promise((_, reject) => setTimeout(() => reject(new Error('too long')), 5000))])",
    'await Promise.race([app.close(), new Promise(r => setTimeout(r, 5000))])',
    'for (const x of places) { if (await isAt(x)) break; await sleep(20) }',
    'await new Promise(done => requestAnimationFrame(() => setTimeout(done)))',
    'await new Promise(setImmediate)',
    't.mock.timers.tick(300)',
    'await h.wait(60_000)',
  ]
  const dir = mkdtempSync(join(tmpdir(), 'fixed-waits-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'tests'))
  const files = new Map<string, string>()
  const write = (kind: string, lines: string[]) => {
    for (const [i, line] of lines.entries()) {
      for (const ext of ['test.ts', 'test.tsx', 'mjs']) {
        const path = `tests/${kind}-${i}.${ext}`
        writeFileSync(join(dir, path), `async function body() { ${line} }\n`)
        files.set(path, line)
      }
    }
  }
  write('wait', waits)
  write('allowed', allowed)
  for (const [path, line] of [['backend/wait-app.ts', 'await sleep(300)'], ['desktop/src/renderer/toast.tsx', "setTimeout(() => setToast(''), 3000)"]] as const) {
    mkdirSync(join(dir, dirname(path)), { recursive: true })
    writeFileSync(join(dir, path), `async function body() { ${line} }\n`)
    files.set(path, line)
  }
  const fixedWaits = RATCHETS.find(r => r.name === 'fixed-waits') ?? assert.fail()
  assert.deepEqual([...(await fixedWaits.collect({ files, tool: toolIn(dir) }))].sort(), [...files.keys()].filter(p => p.includes('/wait-')).sort().map(p => [p, 1]))
})

test('types with the same fields are paired by name, and a different, small or extended one is not', async t => {
  const files = new Map([
    ['a.ts', 'export type Row = { id: string; at: number; tags: { name: string; on: boolean }[] }\ntype Pair = { x: number; y: number }\n'],
    ['b.tsx', "interface Line {\n  tags: {\n    name: string\n    on: boolean\n  }[]\n  at: number\n  id: string\n}\ntype Point = { x: number; y: number }\n"],
    ['c.ts', 'type Loose = { id?: string; at: number; tags: { name: string; on: boolean }[] }\ntype Fixed = { readonly id: string; at: number; tags: { name: string; on: boolean }[] }\n'],
    ['d.ts', 'interface More extends Base { id: string; at: number; tags: { name: string; on: boolean }[] }\ntype Mixed = Base & { id: string; at: number; tags: { name: string; on: boolean }[] }\n'],
    ['e.ts', "type How = { a: 'x' | 'y'; b: () => void; c: number }\ntype Way = {\n  c: number\n  b: () => void\n  a:\n    'x'\n    | 'y'\n}\n"],
  ])
  const dir = mkdtempSync(join(tmpdir(), 'same-types-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, text] of files) writeFileSync(join(dir, path), text)
  const copiedTypes = RATCHETS.find(r => r.name === 'same-types') ?? assert.fail()
  const collect = () => copiedTypes.collect({ files, tool: toolIn(dir) })
  assert.deepEqual(await collect(), new Map([['a.ts Row = b.tsx Line', 1], ['e.ts How = e.ts Way', 1]]))

  const before = await collect()
  files.set('z.ts', 'type Third = { at: number; id: string; tags: { name: string; on: boolean }[] }\n')
  writeFileSync(join(dir, 'z.ts'), files.get('z.ts')!)
  const diff = compare(await collect(), before)
  assert.deepEqual(diff, { added: [['a.ts Row = z.ts Third', 1], ['b.tsx Line = z.ts Third', 1]], grown: [], stale: [] })

  files.delete('b.tsx')
  assert.deepEqual([...(await collect()).keys()].sort(), ['a.ts Row = z.ts Third', 'e.ts How = e.ts Way'], 'an untracked file is left out')
})

test('x! is counted in the backend, the desktop app and the plugins, but not in tests or their setup', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'non-nulls-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const counted = ['backend/core/a.ts', 'desktop/src/main/a.ts', 'desktop/src/renderer/a.tsx', 'plugins/dominus/lib/a.ts', 'scripts/a.ts']
  const allowed = ['backend/core/a.test.ts', 'desktop/src/renderer/a.test.tsx', 'tests/fixtures/a.ts', 'desktop/tests/a.ts', 'plugins/dominus/tests/a.ts', 'backend/services/monitors/watchers/fixtures/a.ts']
  const files = new Map<string, string>()
  for (const path of [...counted, ...allowed]) {
    const text = 'export const f = (x?: string[]) => x![0]!.length\n'
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
    files.set(path, text)
  }
  const nonNulls = RATCHETS.find(r => r.name === 'non-nulls') ?? assert.fail()
  assert.deepEqual([...(await nonNulls.collect({ files, tool: toolIn(dir) }))].sort(), counted.sort().map(p => [p, 2]))
})

test('how a type is laid out does not hide a copy, and what its fields hold does tell types apart', () => {
  const pairs = (a: string[], b: string[]): number => {
    const of = (file: string, fields: string[]) => fields.map(text => ({ file, ruleId: 'x', text, metaVariables: { single: { NAME: { text: 'T', range: { byteOffset: { start: 5 } } } } } }))
    const both = [...of('a.ts', ['id: string', 'at: number', ...a]), ...of('b.ts', ['at: number', 'id: string', ...b])]
    return sameTypes(JSON.stringify(both), new Map([['a.ts', ''], ['b.ts', '']]), 'x').size
  }
  for (const [a, b] of [
    ["how: 'x' | 'y'", "how:\n    | 'x'\n    | 'y'"],
    ["how: 'x' | 'y'", "how: 'y' | 'x'"],
    ['in: { a: string; b: number }', 'in: {\n    b: number,\n    a: string,\n  }'],
    ['in: { a: { c: X; d: Y }; b: number }', 'in: { b: number; a: { d: Y; c: X } }'],
    ['on:  (a: X,  b: Y) => void', 'on: (a: X, b: Y) => void'],
  ] as const) assert.equal(pairs([a], [b]), 1, `${a} is ${b}`)
  for (const [a, b] of [
    ["how: 'x' | 'y'", "how: 'x' | 'z'"],
    ['in: { a: string; b: number }', 'in: { a: string; b?: number }'],
    ['in: { a: string }[]', 'in: { a: string }'],
    ['in: { a: { b: X; c: Y } }', 'in: { a: { b: X }; c: Y }'],
    ['on: (a: X) => void', 'on: (a: Y) => void'],
  ] as const) assert.equal(pairs([a], [b]), 0, `${a} is not ${b}`)
})

test('two types of one name in one file stay apart, and each copy of them counts', () => {
  const of = (file: string, start: number, ruleId = 'x') => ['a: X', 'b: Y', 'c: Z'].map(text => ({ file, ruleId, text, metaVariables: { single: { NAME: { text: 'T', range: { byteOffset: { start } } } } } }))
  const tracked = new Map([['a.ts', ''], ['b.ts', '']])
  assert.deepEqual(sameTypes(JSON.stringify([...of('a.ts', 5), ...of('a.ts', 90), ...of('./b.ts', 5), ...of('b.ts', 200, 'other')]), tracked, 'x'), new Map([['a.ts T = a.ts T', 1], ['a.ts T = b.ts T', 2]]))
})
