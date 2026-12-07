// Contract: every Settings key read outside Node (dominus-editor's and the
// hooks' jq, the tray widget) exists in settings/catalog.ts with the type and
// values its reader expects, and a reader's fallback is the default.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, sandbox } from '../harness.mjs'
import { PLASMOID, needs, nodeJson } from '../fixtures/shell/lib.mjs'

const settings = await import(join(CONF, 'settings/catalog.ts'))
const read = f => readFileSync(f, 'utf8')
const EDITOR = join(BIN, 'dominus-editor')

// dominus-editor's `setting <key> <fallback>` calls, from lines that aren't comments.
const calls = read(EDITOR)
  .split('\n')
  .filter(l => !/^\s*#/.test(l))
  .flatMap(l => [...l.matchAll(/\bsetting ([\w.]+) ([\w.+-]+)/g)].map(m => [m[1], m[2]]))

test('each key dominus-editor reads exists as a choice, its fallback the default', () => {
  assert.deepEqual(calls.map(([key]) => key), ['editor.app', 'editor.window', 'editor.open'])
  for (const [key, fallback] of calls) {
    const r = settings.row(key)
    assert.ok(r, `dominus-editor reads ${key}, which settings.ts doesn't have`)
    assert.equal(r.type, 'choice', key)
    assert.equal(String(r.default), fallback, `${key}'s fallback`)
  }
})

test('dominus-editor’s setting reads the saved value, else the fallback', { skip: needs('jq') }, () => {
  const box = sandbox('contract-editor')
  try {
    const fn = read(EDITOR).match(/^setting\(\) \{\n[\s\S]*?^\}$/m)?.[0]
    assert.ok(fn, 'dominus-editor defines setting()')
    const run = values => {
      box.settings(values)
      return spawnSync('bash', ['-c', `${fn}\nsetting editor.window default`], { env: { ...box.env, AH_SETTINGS: box.env.AGENT_HUB_SETTINGS }, encoding: 'utf8' }).stdout.trim()
    }
    assert.equal(run({}), 'default')
    assert.equal(run({ 'editor.window': 'reuse' }), 'reuse')
  } finally {
    box.cleanup()
  }
})

test('the values the scripts compare a choice with are its choices', () => {
  const values = key => settings.row(key).choices.map(c => c.value)
  const editor = read(EDITOR)
  const named = [...editor.matchAll(/\b(\w+)\) name=/g)].map(m => m[1])
  assert.deepEqual(named, ['code'])
  assert.deepEqual(values('editor.app'), named)
  assert.match(editor, /^ {2}new\) args=\(-n\) ;;$/m)
  assert.match(editor, /^ {2}reuse\) /m)
  assert.deepEqual(values('editor.window'), ['default', 'new', 'reuse'])
  assert.match(editor, /\[\[ \$open == root \]\]/)
  assert.deepEqual(values('editor.open'), ['root', 'folder'])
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

test('dominus-claude-ping’s jq reads tray.tabBell with the same default', { skip: needs('jq') }, () => {
  readsBool(join(BIN, 'dominus-claude-ping'), 'tray.tabBell')
})

test('the fetch-before-worktree hook’s jq reads worktree.fetch with the same default', { skip: needs('jq') }, () => {
  readsBool(join(CONF, '../plugins/dominus/hooks/fetch-before-worktree.sh'), 'worktree.fetch')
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
