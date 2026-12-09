// Contract: the KDE widget (plasmoid/) and the inbox it reads (services/inbox/). The
// widget's section keys and button actions are the tray's, and reply.js,
// which reads what `dominus-tray` prints, does what main.qml relies on.
// reply.js is QML's JavaScript (.pragma library), run here in a vm context of
// its own; the tray's files are read as text, so nothing of it loads.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

import { CONF } from '../harness.mjs'
import { PLASMOID } from '../fixtures/shell/lib.mjs'

const read = f => readFileSync(f, 'utf8')
const qml = name => read(join(PLASMOID, name))

// A QML library script's top-level vars and functions, as one object.
function library(file) {
  const context = vm.createContext({})
  vm.runInContext(read(file).replace(/^\.pragma library$/m, ''), context, { filename: file })
  return context
}
const R = library(join(PLASMOID, 'reply.js'))
const M = library(join(PLASMOID, 'palette.js'))

// The members of a string union type in a .ts file: `export type Name = 'a' | 'b'`.
function union(file, name) {
  const m = new RegExp(`export type ${name} =([^=]+?)\\n\\n`, 's').exec(read(file))
  assert.ok(m, `${name} in ${file}`)
  return [...m[1].matchAll(/'([\w-]+)'/g)].map(x => x[1]).sort()
}
// The members of a list kept as a constant: `export const NAME = ['a', 'b'] as const`.
function constList(file, name) {
  const m = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const`).exec(read(file))
  assert.ok(m, `${name} in ${file}`)
  return [...m[1].matchAll(/'([\w-]+)'/g)].map(x => x[1]).sort()
}
const ROWS = join(CONF, 'services', 'inbox', 'rows.ts')
const SECTIONS = union(ROWS, 'Section')
const ACTIONS = constList(ROWS, 'ACTIONS')

// A JSON-looking array literal a QML property is set to.
const listIn = (text, property) => {
  const m = new RegExp(`property var ${property}: (\\[[^\\]]*\\])`).exec(text)
  assert.ok(m, property)
  return JSON.parse(m[1])
}

test('the widget’s section keys are the tray’s, in every place it names them', () => {
  assert.deepEqual([...listIn(qml('main.qml'), 'sectionKeys')].sort(), SECTIONS)
  const inbox = [...qml('Inbox.qml').matchAll(/\{ key: "(\w+)", glyph: "[^"]+" \}/g)].map(m => m[1])
  assert.deepEqual([...inbox, 'done'].sort(), SECTIONS, 'Inbox.qml draws each section but done, which folds')
  assert.deepEqual(Object.keys(M.section).sort(), SECTIONS, 'palette.js colours each')
})

test('every action the widget names is one the tray offers, and each has its words', () => {
  const inbox = qml('Inbox.qml')
  const named = [
    ...listIn(inbox, 'fills'),
    ...listIn(inbox, 'accents'),
    ...[...inbox.matchAll(/act\("(\w+)", current\.id\)/g)].map(m => m[1]),
    ...[...inbox.matchAll(/\|\| "(\w+)", current\.id\)/g)].map(m => m[1]),
    ...[...qml('main.qml').matchAll(/action === "(\w+)"/g)].map(m => m[1]),
  ]
  assert.ok(named.length >= 12, named.join(' '))
  for (const a of named) assert.ok(ACTIONS.includes(a), `the widget names ${a}, which services/inbox/rows.ts's Action lacks`)
  const words = JSON.parse(read(join(CONF, 'core', 'text.json'))).widget.actions
  assert.deepEqual(Object.keys(words).sort(), ACTIONS, 'text.json’s widget.actions labels each action')
})

test('a cut preview turns the tray’s approve buttons into Review; agent text is shown as text', () => {
  const inbox = qml('Inbox.qml')
  const approvals = read(join(CONF, 'services', 'inbox', 'approvals.ts'))
  const kinds = /export const APPROVE = \{([^}]*)\}/.exec(approvals)
  assert.ok(kinds, 'APPROVE in approvals.ts')
  // A notice's dismiss settles nothing: it isn't an approve action.
  const approve = [...new Set([...kinds[1].matchAll(/: '(\w+)'/g)].map(m => m[1]).filter(a => a !== 'dismiss')), 'again'].sort()
  assert.deepEqual([...listIn(inbox, 'approves')].sort(), approve, 'the widget swaps every approve action, as APPROVE_ACTIONS lists them')
  assert.doesNotMatch(inbox, /current\.actions\[|model: bs\.item\.actions/, 'keys and buttons both go through actionsOf')
  assert.match(inbox, /text: inbox\.message\n\s+textFormat: Text\.PlainText/)
  // A permission whose command the row cut opens its session rather than
  // allowing what wasn't read.
  assert.match(inbox, /a === "allow" \? "go"/)
  assert.match(inbox, /text: inbox\.oneLine\(ls\.item\.title\)[\s\S]*?onTruncatedChanged: if \(\(ls\.item\.actions \|\| \[\]\)\.indexOf\("allow"\) >= 0\) inbox\.setCut/)
  assert.match(qml('main.qml'), /notify-send [^\n]*\n[^\n]*" -- " \+ quote\(/, 'a summary or body starting with - is no option')
})

test('reply.js reads a snapshot, a crash and a stopped command apart', () => {
  // JSON: the vm context's objects have its own Object prototype.
  const data = R.parse({ stdout: '{"items":[],"counts":{}}\n', stderr: '', 'exit code': 0 }, {}).data
  assert.equal(JSON.stringify(data), '{"items":[],"counts":{}}')
  const crash = [
    'file:///x/tray.ts:3',
    '  boom()',
    '  ^',
    'TypeError: boom is not a function',
    '    at file:///x/tray.ts:3:3',
    'Node.js v26.13.0',
  ].join('\n')
  assert.equal(R.parse({ stdout: '', stderr: crash, 'exit code': 1 }, {}).err, 'TypeError: boom is not a function')
  assert.equal(R.parse({ stdout: '', stderr: '', 'exit code': 124 }, {}).err, R.FALLBACK.timedOut)
  assert.equal(R.parse({ stdout: '', stderr: '', 'exit code': 2 }, {}).err, 'it exited with 2')
  assert.equal(R.parse({ stdout: '', stderr: '', 'exit code': 0 }, {}).err, 'it printed nothing')
})

test('every word reply.js falls back on is in text.json’s widget section, as the same text', () => {
  const words = JSON.parse(read(join(CONF, 'core', 'text.json'))).widget
  for (const [key, text] of Object.entries(R.FALLBACK)) assert.equal(words[key], text, `widget.${key}`)
  // A stopped command reads its words from text.json once they've loaded.
  const loaded = { ...words, timedOut: 'took too long' }
  assert.equal(R.parse({ stdout: '', stderr: '', 'exit code': 124 }, loaded).err, 'took too long')
})

test('reply.js fills words as text.ts does, falling back to its own', () => {
  const words = { counts: { you: { one: '{n} needs you', other: '{n} need you' } } }
  assert.equal(R.say(words, 'counts.you', { n: 1 }), '1 needs you')
  assert.equal(R.say(words, 'counts.you', { n: 3 }), '3 need you')
  assert.equal(R.say(words, 'title'), 'Agents')
  assert.equal(R.say(words, 'no.such.words'), '')
  assert.ok(R.missingWords({ title: 'A', actions: { go: 'Go' } }, [{ actions: ['go', 'retry'] }]))
  assert.ok(!R.missingWords({ title: 'A', actions: { go: 'Go' } }, [{ actions: ['go'] }]))
})

test('reply.js matches a layout window by its whole name', () => {
  assert.ok(R.namesWindow('claude — layout-1', 'layout-1'))
  assert.ok(!R.namesWindow('claude — layout-10', 'layout-1'))
  assert.ok(!R.namesWindow('anything', ''))
})

test('the widget polls fast only while it’s open, something needs you, or an act settles', () => {
  const quiet = { counts: { you: 0, broke: 0, work: 2 } }
  assert.equal(R.pollInterval(2000, false, quiet, {}), R.IDLE_POLL_MS)
  assert.equal(R.pollInterval(2000, true, quiet, {}), 2000)
  assert.equal(R.pollInterval(2000, false, { counts: { you: 1 } }, {}), 2000)
  assert.equal(R.pollInterval(2000, false, { counts: { broke: 1 } }, {}), 2000)
  assert.equal(R.pollInterval(2000, false, quiet, { 'a:1': true }), 2000)
  assert.equal(R.pollInterval(30000, false, quiet, {}), 30000, 'a pollMs slower than idle stays')
  assert.equal(R.pollInterval(2000, false, undefined, undefined), R.IDLE_POLL_MS, 'before the first snapshot')
})
