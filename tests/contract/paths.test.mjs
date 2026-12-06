// Contract: every bin/ script and viewer/hub module that a config file, a
// script, a hub module, the tray widget or a Claude Code hook names is there,
// and the scripts are executable.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, REPO, sandbox } from '../harness.mjs'

const read = f => readFileSync(f, 'utf8')
// Programs only: bin/lib/ holds sourced helpers of its own.
const scripts = readdirSync(BIN, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name).sort()
const libs = readdirSync(join(BIN, 'lib')).filter(f => f.endsWith('.sh')).sort().map(f => `lib/${f}`)
const executable = f => (statSync(f).mode & 0o111) === 0o111
const exists = f => {
  try {
    statSync(f)
    return true
  } catch {
    return false
  }
}

// [where it's named, path under CONF]
function references() {
  const refs = []
  const add = (where, rel) => refs.push([where, rel])
  for (const conf of ['layout.conf', 'tmux.conf'])
    for (const m of read(join(CONF, conf)).matchAll(/#\{@conf\}\/(bin\/[\w.-]+)/g)) add(conf, m[1])
  for (const s of [...scripts, ...libs]) {
    const text = read(join(BIN, s))
    for (const m of text.matchAll(/\$(?:GHOSTTY_CONF|\{GHOSTTY_CONF\}|conf)\/((?:bin|viewer|hub|tray|agents|settings|tui|core|daemon)(?:\/[\w.-]+)+)/g))
      add(`bin/${s}`, m[1])
    // ghostty-hub's forever <module>: "$GHOSTTY_CONF/hub/$1".
    for (const m of text.matchAll(/^\s*forever ([\w/.-]+\.ts)/gm)) add(`bin/${s}`, `hub/${m[1]}`)
    // lib/core.sh's popup <client> <w> <h> <border> [-d <dir>] <script>: "$GHOSTTY_CONF/bin/$1".
    for (const m of text.matchAll(/^\s*popup "\$\w+" \S+ \S+ "#[0-9a-f]{6}" (?:-d "\$\w+" )?([\w.-]+)/gm)) add(`bin/${s}`, `bin/${m[1]}`)
    // A file sourced by the path of the script itself.
    for (const m of text.matchAll(/source "\$\(dirname "\$\(readlink -f "\$0"\)"\)\/([\w./-]+)"/g)) add(`bin/${s}`, `bin/${m[1]}`)
  }
  const modules = readdirSync(CONF, { recursive: true, encoding: 'utf8' })
    .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.startsWith('bin/'))
    .map(f => [dirname(f), basename(f)])
  for (const [dir, f] of modules) {
      const text = read(join(CONF, dir, f))
      // core/paths.ts: bin('x') and conf('path').
      for (const m of text.matchAll(/\bbin\('([\w.-]+)'\)/g)) add(`${dir}/${f}`, `bin/${m[1]}`)
      for (const m of text.matchAll(/\bconf\('([\w./-]+)'\)/g)) add(`${dir}/${f}`, m[1])
      for (const m of text.matchAll(/join\((?:CONF|HERE), (?:'\.\.', )?'bin', '([\w.-]+)'\)/g)) add(`${dir}/${f}`, `bin/${m[1]}`)
      for (const m of text.matchAll(/\bpopup\('([\w.-]+)'/g)) add(`${dir}/${f}`, `bin/${m[1]}`)
      for (const m of text.matchAll(/'\.\.\/bin\/([\w.-]+)'/g)) add(`${dir}/${f}`, `bin/${m[1]}`)
      for (const m of text.matchAll(/'\.config\/ghostty\/(bin\/[\w.-]+)'/g)) add(`${dir}/${f}`, m[1])
    }
  for (const m of read(join(CONF, 'config.ghostty')).matchAll(/~\/\.config\/ghostty\/(bin\/[\w.-]+)/g)) add('config.ghostty', m[1])
  const qml = join(REPO, 'plasmoid', 'dev.dotfiles.agents', 'contents', 'ui', 'main.qml')
  for (const m of read(qml).matchAll(/\$HOME\/\.config\/ghostty\/(bin\/[\w.-]+)/g)) add('plasmoid main.qml', m[1])
  const hooks = join(REPO, 'hub-plugin', 'hooks', 'hooks.json')
  for (const m of read(hooks).matchAll(/\$HOME\/\.config\/ghostty\/(bin\/[\w.-]+)/g)) add('hub-plugin hooks.json', m[1])
  // The watchers the plugin's skills run under Monitor.
  const skills = join(REPO, 'hub-plugin', 'skills')
  for (const f of readdirSync(skills, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.md'))) {
    for (const m of read(join(skills, f)).matchAll(/(?:~|\$HOME)\/\.config\/ghostty\/(bin\/dominus-[\w.-]+)/g)) add(`hub-plugin skills/${f}`, m[1])
  }
  // The MCP server Claude Code starts for each session.
  const manifest = join(REPO, 'hub-plugin', '.claude-plugin', 'plugin.json')
  for (const m of read(manifest).matchAll(/\$\{HOME\}\/\.config\/ghostty\/(bin\/[\w.-]+)/g)) add('hub-plugin plugin.json', m[1])
  return refs
}

const REFS = references()

test('the scan finds references in every kind of file that names one', () => {
  // A pattern above that stops matching would leave its files unchecked, so
  // each kind of place must still yield a reference to a file of the kind it names.
  const from = where => REFS.filter(([w]) => w === where || w.startsWith(where)).map(r => r[1])
  const kinds = {
    'layout.conf': /^bin\/ghostty-/,
    'tmux.conf': /^bin\/ghostty-/,
    'config.ghostty': /^bin\/ghostty-/,
    'plasmoid main.qml': /^bin\/ghostty-hub$/,
    'hub-plugin hooks.json': /^bin\/ghostty-/,
    'bin/ghostty-hub': /^hub\/.+\.ts$/,
    'bin/ghostty-lib.sh': /^bin\/lib\/\w+\.sh$/,
    'bin/lib/core.sh': /^settings\/settings\.ts$/,
    'services/': /^bin\/ghostty-/,
  }
  for (const [where, kind] of Object.entries(kinds)) {
    const found = from(where)
    assert.ok(found.some(rel => kind.test(rel)), `nothing found in ${where} like ${kind}: ${found.join(', ') || 'none'}`)
  }
})

test('every referenced file exists, and every referenced bin/ program is executable', () => {
  for (const [where, rel] of REFS) {
    const file = join(CONF, rel)
    assert.ok(exists(file), `${where} names ${rel}, which isn't there`)
    if (rel.startsWith('bin/') && !rel.endsWith('.sh')) assert.ok(executable(file), `${rel} (named in ${where}) isn't executable`)
  }
})

test('every program in bin/ is executable and named somewhere; ghostty-lib.sh is only sourced', () => {
  const named = new Set(REFS.map(r => r[1]))
  for (const s of scripts) {
    assert.ok(named.has(`bin/${s}`), `nothing names bin/${s}`)
    if (s === 'ghostty-lib.sh') assert.equal(executable(join(BIN, s)), false)
    else assert.ok(executable(join(BIN, s)), `bin/${s}`)
  }
})

test('every bin/ script that sources ghostty-lib.sh finds it beside its own real path', () => {
  const sourcing = scripts.filter(s => read(join(BIN, s)).includes('ghostty-lib.sh"'))
  assert.deepEqual(sourcing, [
    'dominus-hook',
    'dominus-mcp',
    'dominus-watch-logs',
    'dominus-watch-pipeline',
    'dominus-watch-pr',
    'dominusd',
    'ghostty-backdrop',
    'ghostty-claude-start',
    'ghostty-diagrams',
    'ghostty-editor',
    'ghostty-help',
    'ghostty-hub',
    'ghostty-keys',
    'ghostty-monitors',
    'ghostty-settings',
    'ghostty-surface',
    'ghostty-tabs',
    'ghostty-term',
    'ghostty-tickets',
    'ghostty-todo-panel',
  ])
  for (const s of sourcing) assert.match(read(join(BIN, s)), /^source "\$\(dirname "\$\(readlink -f "\$0"\)"\)\/ghostty-lib\.sh"$/m)
})

test('lib/core.sh’s setting reads a value through settings.ts, and falls back without one', () => {
  const box = sandbox('contract-paths')
  try {
    box.settings({ 'editor.window': 'new' })
    const setting = (...args) =>
      spawnSync('bash', ['-c', 'source "$1"; shift; setting "$@"', 'bash', join(BIN, 'ghostty-lib.sh'), ...args], { env: box.env, encoding: 'utf8' })
    assert.equal(setting('editor.window', '', 'default').stdout, 'new\n')
    assert.equal(setting('no.such.key', '', 'fallback').stdout, 'fallback\n')
  } finally {
    box.cleanup()
  }
})

// ghostty-hub attach asks Node, and the shell when no Node fits: both must
// find the same claude.
test('lib/core.sh’s claude_bin looks where claudeBin in core/paths.ts does', () => {
  const box = sandbox('contract-paths')
  try {
    const fake = path => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 })
      return path
    }
    const home = box.env.HOME
    const onPath = fake(join(home, 'bin', 'claude'))
    const saved = fake(join(home, 'saved', 'claude'))
    const env = { ...box.env, PATH: '/usr/bin:/bin' }
    const shell = extra =>
      spawnSync('/bin/bash', ['-c', 'source "$1"; claude_bin', 'bash', join(BIN, 'ghostty-lib.sh')], { env: { ...env, ...extra }, encoding: 'utf8' }).stdout
    const node = extra => spawnSync(process.execPath, [join(CONF, 'core/paths.ts'), 'claude'], { env: { ...env, ...extra }, encoding: 'utf8' }).stdout
    const both = (extra, want) => {
      assert.equal(shell(extra), `${want}\n`)
      assert.equal(node(extra), `${want}\n`)
    }
    both({ PATH: `${dirname(onPath)}:/usr/bin:/bin` }, onPath)
    both({ AGENT_HUB_CLAUDE: '/opt/claude' }, '/opt/claude')
    // The one the tab session saved, where contract.json puts it.
    const file = spawnSync('/bin/bash', ['-c', 'source "$1"; echo "$AH_CLAUDE"', 'bash', join(BIN, 'ghostty-lib.sh')], { env, encoding: 'utf8' }).stdout.trim()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${saved}\n`)
    both({}, saved)
    rmSync(file)
    both({}, fake(join(home, '.local/bin/claude')))
  } finally {
    box.cleanup()
  }
})

test('ghostty-keys --tmux writes the layout’s keys through keybinds.ts', () => {
  // --tmux only: the Ghostty half would signal running Ghosttys to reload.
  const box = sandbox('contract-paths')
  try {
    const r = spawnSync('bash', [join(BIN, 'ghostty-keys'), '--tmux'], { env: box.env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(readFileSync(join(dirname(box.env.AGENT_HUB_SETTINGS), 'keys.tmux.conf'), 'utf8'), /bind/)
  } finally {
    box.cleanup()
  }
})

test('the modules the scripts start are there', () => {
  assert.ok(exists(join(CONF, 'daemon/dominusd.ts')), 'the hub and the tray start daemon/dominusd.ts')
})
