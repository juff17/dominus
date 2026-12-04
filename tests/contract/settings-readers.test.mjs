// Contract: every Settings key read outside Node (the bin/ scripts' `setting`,
// popup_opens, the hooks' jq, the tray widget) exists in settings/catalog.ts
// with the type and values its reader expects. A script's fallback is used when
// Node can't answer, so it should be the default.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, sandbox } from '../harness.mjs'
import { PLASMOID, needs, nodeJson } from '../fixtures/shell/lib.mjs'

const settings = await import(join(CONF, 'settings/catalog.ts'))
const read = f => readFileSync(f, 'utf8')
const scripts = readdirSync(BIN).filter(f => statSync(join(BIN, f)).isFile())
const libs = readdirSync(join(BIN, 'lib')).filter(f => f.endsWith('.sh')).sort().map(f => `lib/${f}`)

// [script, key, env var or '', fallback], from lines that aren't comments.
const calls = [...scripts, ...libs].flatMap(s =>
  read(join(BIN, s))
    .split('\n')
    .filter(l => !/^\s*#/.test(l))
    .flatMap(l => [...l.matchAll(/\bsetting ([\w.]+) (''|\w+) ([\w.+-]+)/g)].map(m => [s, m[1], m[2] === "''" ? '' : m[2], m[3]])),
)

test('the scan finds the shell’s setting calls, and each reads its key through settings.ts', () => {
  // The scripts known to read Settings, so a scan that stops matching shows here.
  const readers = new Set(calls.map(([script]) => script))
  for (const script of ['ghostty-editor', 'ghostty-surface', 'ghostty-term', 'lib/layout.sh']) assert.ok(readers.has(script), `no setting call found in ${script}`)
  const box = sandbox('contract-settings')
  try {
    // A value unlike its default where there's one, so the answer can only have
    // come through Node. A choice with one value (editor.app) has no other.
    const other = row =>
      row.type === 'number' ? row.max : row.type === 'bool' ? !row.default : row.type === 'choice' ? (row.choices.find(c => c.value !== row.default)?.value ?? row.default) : row.default
    box.settings(Object.fromEntries(calls.map(([, key]) => [key, other(settings.row(key))])))
    for (const [script, key, , fallback] of calls) {
      const r = spawnSync('bash', ['-c', 'source "$1"; setting "$2" "" "$3"', 'bash', join(BIN, 'ghostty-lib.sh'), key, fallback], { env: box.env, encoding: 'utf8' })
      assert.equal(r.stdout.trim(), String(other(settings.row(key))), `${script}: setting ${key}`)
    }
  } finally {
    box.cleanup()
  }
})

const ONOFF = new Set(['layout.header', 'layout.sidePanel'])

test('each key a script reads exists, with the type it uses and its fallback as the default', () => {
  for (const [script, key, , fallback] of calls) {
    const r = settings.row(key)
    assert.ok(r, `${script} reads ${key}, which settings.ts doesn't have`)
    // Sizes go into tmux as numbers (-w N%, -l N), the layout's on/off
    // parts are compared with false, a key is shown as its label, and the
    // rest are compared as words.
    const type = ONOFF.has(key) ? 'bool' : key.startsWith('layout.') ? 'number' : key.startsWith('keys.') ? 'key' : 'choice'
    assert.equal(r.type, type, key)
    assert.equal(String(r.default), fallback, `${script}: ${key}'s fallback`)
  }
})

test('the values the scripts compare a choice with are its choices', () => {
  const values = key => settings.row(key).choices.map(c => c.value)
  const editor = read(join(BIN, 'ghostty-editor'))
  const named = [...editor.matchAll(/\b(\w+)\) name=/g)].map(m => m[1])
  assert.deepEqual(named, ['code'])
  assert.deepEqual(values('editor.app'), named)
  assert.match(editor, /^ {2}new\) args=\(-n\) ;;$/m)
  assert.match(editor, /^ {2}reuse\) /m)
  assert.deepEqual(values('editor.window'), ['default', 'new', 'reuse'])
  assert.match(editor, /\[\[ \$open == root \]\]/)
  assert.deepEqual(values('editor.open'), ['root', 'folder'])
  assert.match(read(join(BIN, 'ghostty-surface')), /== shown \]\]/)
  assert.deepEqual(values('workspace.viewerShown'), ['hidden', 'shown'])
})

test('popup_opens is asked about built-in mode ids only', () => {
  const ids = scripts.flatMap(s => [...read(join(BIN, s)).matchAll(/popup_opens (\w+)/g)].map(m => m[1]))
  assert.deepEqual(ids.sort(), ['diagrams', 'todo'])
  for (const id of ids) assert.ok(settings.BUILTIN_MODES.some(m => m.id === id))
})

// What the jq program a script reads `key` with prints for a settings file
// holding each of `files`, run the way the script runs it. The script is
// read only to find its program, so the program itself is what's checked.
function jqReads(script, key, files) {
  const program = [...read(script).matchAll(/\bjq -r '([^']*)' "\$settings"/g)].map(m => m[1]).find(p => p.includes(`"${key}"`))
  assert.ok(program, `${script} reads ${key} with jq`)
  const box = sandbox('contract-jq')
  try {
    return files.map((content, i) => {
      const r = spawnSync('jq', ['-r', program, box.write(`settings-${i}.json`, content)], { encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      return r.stdout.trim()
    })
  } finally {
    box.cleanup()
  }
}

// A bool's reader gives the catalog's default when the key is missing, and
// the value when it's set either way.
function readsBool(script, key) {
  const row = settings.row(key)
  assert.equal(row.type, 'bool', key)
  assert.deepEqual(jqReads(script, key, [{}, { other: false }, { [key]: false }, { [key]: true }]), [
    String(row.default),
    String(row.default),
    'false',
    'true',
  ])
}

test('ghostty-claude-ping’s jq reads tray.tabBell with the same default', { skip: needs('jq') }, () => {
  readsBool(join(BIN, 'ghostty-claude-ping'), 'tray.tabBell')
})

test('the fetch-before-worktree hook’s jq reads worktree.fetch with the same default', { skip: needs('jq') }, () => {
  readsBool(join(CONF, '../hub-plugin/hooks/fetch-before-worktree.sh'), 'worktree.fetch')
})

test('the inbox’s widgetSettings reads keys settings.ts has', () => {
  const inbox = read(join(CONF, 'services/inbox/inbox.ts'))
  const from = inbox.indexOf('export function widgetSettings')
  const body = inbox.slice(from, inbox.indexOf('\n}\n', from))
  const keys = [...new Set([...body.matchAll(/s\['([\w.]+)'\]/g)].map(m => m[1]))]
  assert.ok(keys.length >= 14)
  for (const k of keys) assert.ok(settings.row(k), k)
})

test('every setting("…", fallback) the widget reads is in widgetSettings, with the fallback as its default', () => {
  const qml = readdirSync(PLASMOID)
    .filter(f => f.endsWith('.qml'))
    .flatMap(f => [...read(join(PLASMOID, f)).matchAll(/\bsetting\("(\w+)", ([^)]*?)\)/g)].map(m => [m[1], JSON.parse(m[2])]))
  const box = sandbox('contract-widget')
  let defaults
  try {
    defaults = nodeJson(box, `const t = await import(${JSON.stringify(join(CONF, 'services/inbox/inbox.ts'))}); console.log(JSON.stringify(t.widgetSettings()))`)
  } finally {
    box.cleanup()
  }
  assert.deepEqual([...new Set(qml.map(([k]) => k))].sort(), [
    'count',
    'desktop',
    'flashMs',
    'foldDone',
    'inboxHeight',
    'inboxWidth',
    'messageMs',
    'pollMs',
    'quiet',
    'ring',
    'sound',
    'soundBroke',
    'soundFile',
    'soundYou',
  ])
  for (const [k, fallback] of qml) {
    assert.ok(k in defaults, `the widget reads ${k}, which widgetSettings doesn't give`)
    assert.deepEqual(fallback, defaults[k], `${k}: the widget's fallback`)
  }
})
