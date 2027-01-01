import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'
import { pictureOf, problemsIn, readRun, scoreOf } from '../evals/diagrams/read.mjs'
import { median, tableOf } from '../evals/diagrams/summary.mjs'

const PLUGIN = join(REPO, 'plugins/diagram-pane')
const { drawLayout } = await import(join(PLUGIN, 'hooks/layout/draw.ts'))
const { readSpec } = await import(join(PLUGIN, 'hooks/layout/spec.ts'))
const { solve } = await import(join(PLUGIN, 'hooks/layout/solve.ts'))
const { checkSvg, readSource } = await import(join(PLUGIN, 'render/check.mjs'))

const OUTLINES = {
  map: `map
title: How an upload moves
[Edge]
web: Web app | uploads
gw: Gateway
[Work]
up!: Uploader
ok?: Resized?
[Stores]
obj: Object store
q: Queue
web -> gw: POST /uploads
gw => up: passes it on
up -> obj: writes
up -> q: adds a job
q -> ok: takes a job
ok --> q: no, again
ok -> obj: yes
dashed: a retry`,
  states: `states
draft: Draft
open: Open
done: Done
gone: Cancelled
draft -> open: sent
open -> done: paid
open -> gone: after a day
done -> open: reopened`,
  sequence: `sequence
a: Browser
b: Server
c: Store
a -> b: GET /items
b -> c: read
c --> b: rows
if there are rows
b --> a: 200
else there are none
b -> b: log it
b --> a: 404
end`,
  swimlanes: `swimlanes
[Customer]
ask: Asks
told: Is told
[Agent]
check: Checks
ok?: Allowed?
[Bank]
pay: Pays
ask -> check
check -> ok
ok -> pay: yes
ok --> told: no
pay -> told`,
  layers: `layers
[App]
ui: Window
[Services]
notes: Notes
sync: Sync
[Machine]
disk: Disk
net: Network
ui => notes
notes => disk: writes
sync -> net`,
  timeline: `timeline
- 14:02 | Change | limit cut
- 14:05 | Timeouts
! 14:23 | Alert
o 15:00 | Review
14:05 => 14:23: no alert
14:02 -> 15:00: whole outage`,
  compare: `compare
[Before | slow]
api: API
db: Database
api -> db: queries
[After | fast]
api: API
db: Database
idx: Index
api -> idx: reads
db -> idx: feeds`,
}

const number = (tag, name) => Number(new RegExp(` ${name}="([-\\d.]+)"`).exec(tag)?.[1])
const boxesIn = svg =>
  [...svg.matchAll(/<rect [^>]*rx="10"[^>]*>/g)].map(([tag]) => {
    const [x, y] = [number(tag, 'x'), number(tag, 'y')]
    return { x, y, r: x + number(tag, 'width'), b: y + number(tag, 'height') }
  })
const textsIn = svg => [...svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map(m => m[1])
const drawn = outline => {
  const made = drawLayout(outline)
  assert.equal(made.error, undefined)
  return made.svg
}

for (const [kind, outline] of Object.entries(OUTLINES))
  test(`a ${kind} outline becomes an SVG the drawing page takes`, () => {
    const svg = drawn(outline)
    assert.equal(checkSvg(svg).error, undefined)
    assert.doesNotMatch(svg, /NaN|undefined|Infinity/)
    const words = textsIn(svg).join(' ')
    const names = [...outline.matchAll(/^(?:[\w]+[?!]?: |[-!o] )([^|\n]+)/gm)].map(m => m[1].trim())
    for (const name of names) for (const word of name.split(/\s+/)) assert.ok(words.includes(word), `${word} is in the picture`)
  })

test('no two boxes of a picture overlap', () => {
  for (const kind of ['map', 'states', 'swimlanes', 'layers']) {
    const boxes = boxesIn(drawn(OUTLINES[kind]))
    assert.ok(boxes.length > 2, kind)
    boxes.forEach((a, i) => {
      for (const b of boxes.slice(i + 1)) assert.ok(a.r <= b.x || b.r <= a.x || a.b <= b.y || b.b <= a.y, `${kind}: ${JSON.stringify([a, b])}`)
    })
  }
})

const node = (id, c, r) => ({ id, c, r, w: 120, h: 50, isDiamond: false })
const wire = (from, to, label) => ({ from, to, lines: [label], isBoth: false })
const meets = (a, b) => a.x < b.r && a.r > b.x && a.y < b.b && a.b > b.y

test('every label finds a place clear of boxes, lines and other labels', () => {
  const nodes = [node('a', 0, 0), node('b', 1, 0), node('c', 0, 1), node('d', 1, 1)]
  const wires = [wire('a', 'b', 'a long label here'), wire('b', 'a', 'and one going back'), wire('a', 'd', 'crossing over'), wire('c', 'b', 'crossing under'), wire('c', 'd', 'straight')]
  const made = solve({ nodes, wires, cols: 2, rows: 2, frame: 'none', names: [] })
  const labels = made.labels.map(l => l.rect)
  assert.equal(made.labels.filter(l => l.isStuck).length, 0)
  labels.forEach((label, i) => {
    for (const box of made.rects.values()) assert.ok(!meets(label, box), `label ${i} on a box`)
    for (const other of labels.slice(i + 1)) assert.ok(!meets(label, other), `label ${i} on a label`)
    for (const points of made.lines)
      points.slice(1).forEach((p, n) => {
        const q = points[n]
        assert.ok(!meets(label, { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), r: Math.max(p.x, q.x), b: Math.max(p.y, q.y) }), `label ${i} on a line`)
      })
  })
})

test('a line goes around a box that stands between its ends', () => {
  const made = solve({ nodes: [node('a', 0, 0), node('b', 1, 0), node('c', 2, 0)], wires: [wire('a', 'c', 'past b')], cols: 3, rows: 1, frame: 'none', names: [] })
  const box = made.rects.get('b')
  const [points] = made.lines
  points.slice(1).forEach((p, n) => {
    const q = points[n]
    assert.ok(!meets(box, { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), r: Math.max(p.x, q.x), b: Math.max(p.y, q.y) }))
  })
})

test('a swimlane’s steps run left to right', () => {
  const boxes = boxesIn(drawn('swimlanes\n[A]\none: One\nthree: Three\nfive: Five\n[B]\ntwo: Two\nfour: Four\none -> two\ntwo -> three\nthree -> four\nfour -> five'))
  const [one, three, five, two, four] = boxes.map(b => b.x)
  const steps = [one, two, three, four, five]
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b))
})

test('compare marks what only one side has', () => {
  const svg = drawn(OUTLINES.compare)
  assert.match(svg, /only in Before/)
  assert.match(svg, /only in After/)
  assert.equal([...svg.matchAll(/<rect [^>]*stroke="#7fb0f5"[^>]*rx="10"|<rect [^>]*rx="10"[^>]*stroke="#7fb0f5"/g)].length, 1, 'only the index is new')
})

test('a part with longer words in After still fits its box', () => {
  const svg = drawn('compare\n[Before]\napi: API\ndb: Database\napi -> db: reads\n[After]\napi: API | pooled, 40 ms at p95\ndb: Database and read replica\napi -> db: reads')
  const boxes = boxesIn(svg)
  assert.equal(boxes.length, 4)
  const detail = 'pooled, 40 ms at p95'
  for (const box of [boxes[0], boxes[2]]) assert.ok(box.r - box.x > detail.length * 7.2 + 20, `${box.r - box.x} wide`)
  assert.equal(boxes[0].r - boxes[0].x, boxes[2].r - boxes[2].x, 'the same part is as big on both sides')
})

test('a box before the first group isn’t put inside it, and a group named again goes on', () => {
  const read = outline => readSpec(outline).spec
  const loose = read('map\nuser: User\n[Backend]\napi: API\nuser -> api')
  assert.deepEqual(loose.groups.map(g => g.name), ['', 'Backend'])
  assert.deepEqual(loose.boxes.map(b => b.group), [0, 1])
  const again = read('swimlanes\n[A]\none: One\n[B]\ntwo: Two\n[A]\nthree: Three')
  assert.deepEqual(again.groups.map(g => g.name), ['A', 'B'])
  assert.deepEqual(again.boxes.map(b => b.group), [0, 1, 0])
})

test('a frame opens with or without a colon', () => {
  for (const colon of ['', ':']) {
    const { spec } = readSpec(`sequence\na: A\nb: B\nif${colon} it works\na -> b: go\nelse${colon} it fails\nb -> a: no\nend`)
    assert.deepEqual(spec.boxes.map(b => b.id), ['a', 'b'])
    assert.deepEqual(spec.steps.map(s => s.text ?? s.kind), ['If it works', 'message', 'Else it fails', 'message', 'close'])
  }
})

test('an outline that can’t be read names its lines', () => {
  /** @type {[string, RegExp][]} */
  const cases = [
    ['flowchart TD\na: A', /first line names the layout: map, states/],
    ['map\na: A\na -> b: goes', /names "b", and no box/],
    ['map\na: A\n?? what', /line 3: can't read/],
    ['map\na: A\na: B', /line 3: there are two boxes called a/],
    ['map\na: A\na -> a: again', /points at itself/],
    ['swimlanes\na: A', /needs groups/],
    ['compare\n[Only]\na: A', /needs two groups/],
    ['timeline\n- 1 | A\n1 -> 2: bar', /line 3: no event at "2"/],
    ['timeline', /needs events/],
    ['timeline\n[Phase 1]\n- 1 | A', /line 2: timeline takes no groups/],
    ['sequence\na: A\nelse no', /line 3: "else" closes nothing/],
    ['map\na: A\nplain: Plain text\na -> plain: reads', /"plain" can't be a box's id/],
    [`map\na: A\nb: B\n${Array.from({ length: 81 }, () => 'a -> b').join('\n')}`, /81 arrows are too many/],
    ['map\ntitle: x', /no boxes/],
    [`map\n${Array.from({ length: 41 }, (_, i) => `b${i}: B`).join('\n')}`, /41 boxes are too many/],
  ]
  for (const [outline, says] of cases) assert.match(readSpec(outline).error ?? '', says, outline)
})

test('words in an outline stay words, whatever they hold', () => {
  const svg = drawn('map\ntitle: <script>alert(1)</script>\na: <image href="https://example.test/x"> | on load = "x" onload=1\nb: & "quotes"\na -> b: </text><foreignObject>')
  assert.equal(checkSvg(svg).error, undefined)
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|onload\s*=/i)
})

test('the biggest outline is placed before the drawing process gives up', () => {
  const boxes = Array.from({ length: 40 }, (_, i) => `${i % 5 ? '' : `[Group ${i}]\n`}b${i}: Box ${i}`)
  const arrows = Array.from({ length: 80 }, (_, i) => `b${(i * 7) % 40} -> b${(i * 11 + 3) % 40}: step ${i}`).filter(a => !/b(\d+) -> b\1:/.test(a))
  const began = performance.now()
  drawn(['map', ...boxes, ...arrows].join('\n'))
  assert.ok(performance.now() - began < 30_000)
})

test('a hand-placed SVG that could run script or reach outside is refused', () => {
  const svg = inner => `<svg viewBox="0 0 10 10">${inner}</svg>`
  assert.equal(checkSvg(svg('<rect width="4" height="4"/>')).error, undefined)
  for (const bad of ['<script>1</script>', '<SCRIPT href="x"/>', '<foreignObject/>', '<rect onclick="x"/>', '<rect onload = "x"/>']) assert.match(checkSvg(svg(bad)).error ?? '', /no <script>/, bad)
  for (const bad of ['<image href="https://example.test/a.png"/>', '<image href="file:///etc/hosts"/>', "<image xlink:href='//example.test/a'/>", '<image src = "http://example.test"/>']) assert.match(checkSvg(svg(bad)).error ?? '', /no outside links/, bad)
  assert.match(checkSvg('<p>hi</p>').error, /one <svg>/)
  assert.match(checkSvg('<svg></svg>').error, /viewBox/)
  assert.match(checkSvg('<svg viewBox="0 0 0 5"></svg>').error, /above 0/)
  assert.match(checkSvg('<svg viewBox="0 0 NaN 5"><marker viewBox="0 0 10 10"/></svg>').error, /viewBox/)
})

test('the drawing process checks an SVG before it draws, its own included', async () => {
  const bad = await readSource('svg', '<svg viewBox="0 0 10 10"><script>1</script></svg>')
  assert.match(bad.checked?.error ?? '', /no <script>/)
  assert.match((await readSource('layout', 'nonsense')).checked?.error ?? '', /first line names the layout/)
  const good = await readSource('layout', 'map\na: A\nb: B\na -> b')
  assert.equal(good.checked?.error, undefined)
  assert.ok((good.checked?.w ?? 0) > 0)
  assert.equal((await readSource('mermaid', 'flowchart TD')).source, 'flowchart TD')
})

test('every arrow is in the picture, with its label, head and style', () => {
  const svg = drawn('map\na: A\nb: B\nc: C\na -> b: plain one\nb --> c: dashed one\nc => a: main one\na <-> c: both ways')
  const lines = [...svg.matchAll(/<path [^>]*marker-end[^>]*>/g)].map(m => m[0])
  assert.deepEqual(lines.map(l => /marker-end="url\(#(\w+)\)"/.exec(l)?.[1]), ['plain', 'dashed', 'accent', 'plain'])
  assert.deepEqual(lines.map(l => l.includes('stroke-dasharray')), [false, true, false, false])
  assert.deepEqual(lines.map(l => l.includes('marker-start')), [false, false, false, true])
  const words = textsIn(svg).join(' ')
  for (const label of ['plain one', 'dashed one', 'main one', 'both ways']) assert.ok(words.includes(label), label)
})

test('a timeline of one event, or of words for times, still has a size', () => {
  for (const outline of ['timeline\n- Q3 | Launch', 'timeline\n- Q3 | One\n- Q4 | Two\n- later | Three']) assert.doesNotMatch(drawn(outline), /NaN/)
})

test('the skill’s own example is one the tool draws', () => {
  const skill = readFileSync(join(PLUGIN, 'skills/make-diagram/SKILL.md'), 'utf8')
  const outline = /```\n(map\n[\s\S]*?)```/.exec(skill)?.[1]
  assert.ok(outline)
  drawn(outline)
})

const at = s => new Date(Date.UTC(2030, 0, 1, 0, 0, s)).toISOString()
const asks = s => ({ type: 'system', subtype: 'status', status: 'requesting', written_at: at(s) })
const wrote = tokens => ({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: tokens } } })
const calls = (id, name) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } })
const answers = (id, s, text, isError = false) => ({ type: 'user', timestamp: at(s), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] } })

test('the benchmark counts time, tokens and tries up to the picture that showed', () => {
  const SHOW = 'mcp__diagram-pane__show_svg'
  const events = [
    { type: 'system', subtype: 'init', model: 'claude-test' },
    asks(0),
    calls('1', 'Skill'),
    wrote(10),
    answers('1', 2, 'ok'),
    asks(2),
    calls('2', SHOW),
    wrote(100),
    answers('2', 12, 'Not shown: the layout check found 3 problems', true),
    asks(12),
    calls('3', SHOW),
    wrote(50),
    answers('3', 20, 'Shown'),
    asks(20),
    wrote(1000),
    { type: 'result', result: 'done' },
  ]
  const { said, ...run } = readRun(events.map(e => JSON.stringify(e)).join('\n'))
  assert.deepEqual(run, { model: 'claude-test', shown: true, tool: 'show_svg', seconds: 20, readSeconds: 2, firstSeconds: 10, retrySeconds: 8, tokens: 160, attempts: 2, problems: [3, 0], isForced: false })
  assert.equal(said, 'done')
})

test('the benchmark says when nothing was drawn, and reads scores', () => {
  const none = readRun(JSON.stringify(asks(0)))
  assert.equal(none.shown, false)
  assert.equal(none.seconds, null)
  assert.equal(none.retrySeconds, null)
  assert.equal(problemsIn('Mermaid failed to render', true), 1)
  assert.equal(problemsIn('Shown in the app', false), 0)
  assert.equal(problemsIn('Shown in the app. The layout check found 2 problems left in it', false), 2)
  assert.equal(pictureOf(['panes', '20-b.png', '10-a.svg', '10-a.png']), '10-a.png')
  const said = JSON.stringify({ result: 'Here: {"faults": ["one"], "correct": 4, "readable": 2, "clean": 3}' })
  assert.deepEqual(scoreOf(said), { quality: 9, correct: 4, readable: 2, clean: 3, faults: ['one'] })
  assert.throws(() => scoreOf(JSON.stringify({ result: '{"correct": 9, "readable": 1, "clean": 1}' })), /correct 9/)
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([1, 2]), 1.5)
})

test('the table has every measure for each mode, over the runs that count', () => {
  const row = (mode, over) => ({ mode, request: 'x', shown: true, tool: mode === 'mermaid' ? 'show' : 'show_layout', seconds: 10, readSeconds: 2, firstSeconds: 7, retrySeconds: 1, tokens: 500, attempts: 2, problems: [3, 0], quality: 8, ...over })
  const rows = [row('mermaid', {}), row('quality', { seconds: 20, readSeconds: 3, firstSeconds: 11, retrySeconds: 6, tokens: 900, attempts: 3, problems: [1, 1, 1], quality: 9 }), row('quality', { shown: false, tool: '', seconds: null, readSeconds: null, firstSeconds: null, retrySeconds: null, tokens: 7, attempts: 0, problems: [], quality: 0 })]
  assert.deepEqual(tableOf({ rows }).split('\n'), [
    '|  | Shown | Seconds | Reading | First draw | Retries | Output tokens | Tries | Problems a try | Quality | Mean quality |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    '| **mermaid, all** | 1/1 | 10 | 2 | 7 | 1 | 500 | 2 | 1.5 | 8 | 8.0 |',
    '| mermaid, x | 1/1 | 10 | 2 | 7 | 1 | 500 | 2 | 1.5 | 8 | 8.0 |',
    '| **quality, all** | 1/2 | 20 | 3 | 11 | 6 | 900 | 3 | 1.0 | 4.5 | 4.5 |',
    '| quality, x | 1/2 | 20 | 3 | 11 | 6 | 900 | 3 | 1.0 | 4.5 | 4.5 |',
  ])
  const odd = tableOf({ rows: [row('quality', { quality: null }), row('quality', { tool: 'show' })] })
  assert.match(odd, /1 not scored: the judge failed\n1 drawn in the other mode$/)
})
