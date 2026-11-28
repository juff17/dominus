// Safety: apply() runs tmux source-file on the layout server and sends
// SIGUSR2 to every Ghostty process pgrep finds. Its tests run it in a child
// process whose PATH starts with stubs: tmux records its argv, and pgrep
// prints only the pids of processes the test spawned, so no real tmux or
// Ghostty is reached. Its files go to a temp folder (AGENT_HUB_SETTINGS,
// XDG_CONFIG_HOME).
//   node --test ghostty/settings/keybinds.test.ts
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { KEY_ROWS, type KeyValues, RESERVED, captured, clash, ghosttyConf, ghosttyFile, layoutConf, statements, tmuxConf, tmuxFile, tmuxKey } from './keybinds.ts'
import { row } from './catalog.ts'

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'

const CONF = readFileSync(layoutConf(), 'utf8')
const defaults = () => Object.fromEntries(KEY_ROWS.map(r => [r.key, r.default]))
const bound = (text: string) => text.split('\n').filter(l => l.startsWith('bind -n ')).map(l => l.split(' ')[2])

test('every alt row has its statement in layout.conf, and no default is reserved', () => {
  const all = statements(CONF)
  for (const r of KEY_ROWS.filter(r => r.kind === 'alt')) assert.ok(all.has(tmuxKey(r.default)), r.key)
  for (const r of KEY_ROWS) assert.equal(RESERVED[r.default], undefined, r.key)
})

test('a statement runs over the lines its braces keep open', () => {
  const all = statements('bind -n M-a {\n  one\n  if -F "#{x}" { two }\n}\nbind -n M-b run x\nset -g y')
  assert.equal(all.get('M-a'), 'bind -n M-a {\n  one\n  if -F "#{x}" { two }\n}')
  assert.equal(all.get('M-b'), 'bind -n M-b run x')
})

test('the defaults bind each alt row where layout.conf does', () => {
  assert.deepEqual(bound(tmuxConf(defaults(), CONF)).sort(), KEY_ROWS.filter(r => r.kind === 'alt').map(r => tmuxKey(r.default)).sort())
})

test('a moved key binds the same command at the new key, and an unbound one binds nothing', () => {
  const text = tmuxConf({ ...defaults(), 'keys.help': 'alt+x', 'keys.todo': '' }, CONF)
  const keys = bound(text)
  assert.ok(keys.includes('M-x') && !keys.includes('M-h') && !keys.includes('M-t'))
  assert.match(text, /^bind -n M-x run-shell -b '"#\{@conf\}\/bin\/ghostty-help"/m)
  assert.match(text, /^unbind -q -n M-h$/m)
})

test('an alt key layout.conf binds for something else is never unbound', () => {
  const text = tmuxConf(defaults(), `${CONF}\nbind -n M-q run other\n`)
  assert.doesNotMatch(text, /^unbind -q -n M-q$/m)
  assert.match(text, /^unbind -q -n M-z$/m)
})

test('Ghostty gets lines only for keys moved off their default', () => {
  assert.equal(ghosttyConf(defaults()).split('\n').filter(l => l.startsWith('keybind')).length, 0)
  const lines = ghosttyConf({ ...defaults(), 'keys.newTab': 'ctrl+shift+y', 'keys.closeTab': '' }).split('\n').filter(l => l.startsWith('keybind'))
  assert.deepEqual(lines, ['keybind = ctrl+shift+t=unbind', 'keybind = ctrl+shift+x=unbind', 'keybind = ctrl+shift+y=csi:9001~'])
})

test('a Ghostty row moved onto a default another row gave up stays bound there', () => {
  // Hub comes before New window in KEY_ROWS, so New window's unbind of
  // ctrl+shift+n must not land after Hub's bind of it: in Ghostty the later line wins.
  const lines = ghosttyConf({ ...defaults(), 'keys.newWindow': 'ctrl+shift+m', 'keys.hub': 'ctrl+shift+n' }).split('\n').filter(l => l.startsWith('keybind'))
  const last = (key: string) => lines.findLast(l => l.startsWith(`keybind = ${key}=`))
  assert.equal(last('ctrl+shift+n'), 'keybind = ctrl+shift+n=csi:9007~')
  assert.equal(last('ctrl+shift+m'), 'keybind = ctrl+shift+m=new_window')
  assert.equal(last('ctrl+shift+a'), 'keybind = ctrl+shift+a=unbind')
})

test('a moved key that passes itself through elsewhere passes the new key', () => {
  const text = tmuxConf({ ...defaults(), 'keys.viewer': 'alt+x' }, CONF)
  const viewer = text.slice(text.indexOf('bind -n M-x '))
  assert.match(viewer, /^bind -n M-x if -F "#\{==:#\{window_name\},work\}"/)
  assert.match(viewer, /\{ send-keys M-x \}/)
  assert.doesNotMatch(text, /send-keys M-v\b/)
})

test('a keypress names an alt key with or without alt, and a Ghostty key with or without ctrl', () => {
  const alt = row('keys.help')
  const gh = row('keys.newTab')
  assert.equal(captured(alt, '\x1bx'), 'alt+x')
  assert.equal(captured(alt, 'x'), 'alt+x')
  assert.equal(captured(alt, '\x1bX'), 'alt+x')
  assert.equal(captured(gh, 'y'), 'ctrl+shift+y')
  assert.equal(captured(gh, '\x19'), 'ctrl+shift+y')
  for (const k of ['\x1b[A', '\r', '\t', '-', ' ']) assert.equal(captured(alt, k), null, JSON.stringify(k))
})

test('a key another row or something else has clashes', () => {
  const v = defaults()
  assert.match(clash(row('keys.help'), 'alt+t', v)!, /Todo popup/)
  assert.match(clash(row('keys.help'), 'alt+a', v)!, /Approvals popup/)
  assert.match(clash(row('keys.help'), 'alt+p', v)!, /Claude Code/)
  assert.match(clash(row('keys.newTab'), 'ctrl+shift+c', v)!, /copy/)
  // The layout no longer goes to a tab with Alt+digit, so a row may take one.
  assert.equal(clash(row('keys.help'), 'alt+1', v), null)
  assert.equal(clash(row('keys.help'), 'alt+9', v), null)
  assert.equal(clash(row('keys.help'), 'alt+h', v), null)
  assert.equal(clash(row('keys.help'), 'alt+x', v), null)
  assert.equal(clash(row('keys.help'), '', v), null)
})

test('for the defaults: a header, every letter and digit unbound, then each alt row bound as layout.conf has it', () => {
  const lines = tmuxConf(defaults(), CONF).split('\n')
  assert.equal(lines[0], '# Written by Settings › Keybinds (settings/keybinds.ts); changes here are overwritten.')
  const unbinds = lines.filter(l => l.startsWith('unbind'))
  // layout.conf binds no Alt+digit, so a server that still has the old tab
  // keys (Alt+1 … Alt+9) loses them too.
  assert.equal(unbinds.length, 36)
  assert.equal(unbinds[0], 'unbind -q -n M-a')
  assert.equal(unbinds.at(-1), 'unbind -q -n M-9')
  const all = statements(CONF)
  const body = lines.slice(37).join('\n')
  assert.equal(body, `${KEY_ROWS.filter(r => r.kind === 'alt').map(r => all.get(`M-${r.default.slice(4)}`)).join('\n')}\n`)
  assert.ok(tmuxConf(defaults(), CONF).endsWith('\n'))
})

test('a row whose default layout.conf no longer binds binds nothing', () => {
  const text = tmuxConf(defaults(), CONF.replace(/^bind -n M-h .*$/m, ''))
  assert.ok(!text.includes('ghostty-help'))
})

test('Ghostty lines: a moved key unbinds the default and sends the same thing at the new one, every unbind first', () => {
  assert.equal(
    ghosttyConf({ ...defaults(), 'keys.newWindow': 'ctrl+shift+m', 'keys.hub': 'ctrl+shift+y' }),
    [
      '# Written by Settings › Keybinds (settings/keybinds.ts); changes here are overwritten.',
      'keybind = ctrl+shift+a=unbind',
      'keybind = ctrl+shift+n=unbind',
      'keybind = ctrl+shift+y=csi:9007~',
      'keybind = ctrl+shift+m=new_window',
      '',
    ].join('\n'),
  )
  // A value missing from the settings is the default, not a key taken off; '' takes it off.
  assert.equal(ghosttyConf({}), ghosttyConf(defaults()))
  assert.doesNotMatch(ghosttyConf({}), /unbind/)
  assert.match(ghosttyConf({ ...defaults(), 'keys.board': '' }), /^keybind = ctrl\+shift\+b=unbind$/m)
  assert.equal(tmuxConf({}, CONF), tmuxConf(defaults(), CONF))
})

test('the tmux file sits beside the settings file; Ghostty’s under XDG_CONFIG_HOME/ghostty', () => {
  const was = [process.env.AGENT_HUB_SETTINGS, process.env.XDG_CONFIG_HOME]
  try {
    process.env.AGENT_HUB_SETTINGS = '/x/state/agent-hub/settings.json'
    process.env.XDG_CONFIG_HOME = '/x/config'
    assert.equal(tmuxFile(), '/x/state/agent-hub/keys.tmux.conf')
    assert.equal(ghosttyFile(), '/x/config/ghostty/keys.local.ghostty')
  } finally {
    ;[process.env.AGENT_HUB_SETTINGS, process.env.XDG_CONFIG_HOME] = was
  }
})

test('captured: a lone ctrl key on an alt row, and two-byte keys that aren’t alt, name nothing', () => {
  const alt = row('keys.help')
  const gh = row('keys.newTab')
  assert.equal(captured(alt, '\x01'), null)
  assert.equal(captured(gh, '\x01'), 'ctrl+shift+a')
  assert.equal(captured(gh, 'Y'), 'ctrl+shift+y')
  assert.equal(captured(alt, '7'), 'alt+7')
  assert.equal(captured(alt, 'ab'), null)
  assert.equal(captured(gh, '\x1bn'), 'ctrl+shift+n')
})

test('clash: a Ghostty row against another Ghostty row, and a reserved key on any row', () => {
  const v = defaults()
  assert.equal(clash(row('keys.newTab'), 'ctrl+shift+x', v), `ctrl+shift+x is taken by ${row('keys.closeTab').label}`)
  assert.equal(clash(row('keys.newTab'), 'ctrl+shift+w', v), `ctrl+shift+w is taken by ${row('keys.workspace').label}`)
  assert.equal(clash(row('keys.newTab'), 'ctrl+shift+t', v), null)
  assert.equal(clash(row('keys.help'), 'alt+b', v), 'alt+b is taken by the shell (word back)')
  // Rows of the other kind never clash: an alt row is only checked against alt rows.
  assert.equal(clash(row('keys.help'), 'ctrl+shift+a', v), null)
  assert.equal(clash(row('keys.help'), 'alt+t', v), `alt+t is taken by ${row('keys.todo').label}`)
})

test('apply writes both files, sources the tmux one on the layout socket, and signals only Ghosttys that catch SIGUSR2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keybinds-test-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const got = join(dir, 'got-usr2')
  const catcher = spawn(process.execPath, ['-e', `process.on('SIGUSR2', () => { require('fs').writeFileSync(${JSON.stringify(got)}, 'yes'); process.exit(0) }); setInterval(() => {}, 1000)`], { stdio: 'ignore' })
  const plain = spawn('sleep', ['60'], { stdio: 'ignore' })
  try {
    const caught = (pid: number | undefined) => {
      const m = /^SigCgt:\s*([0-9a-f]+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))
      return m && (BigInt(`0x${m[1]}`) >> 11n) & 1n
    }
    for (const end = Date.now() + 3000; !caught(catcher.pid) && Date.now() < end; ) await new Promise(r => setTimeout(r, 20))
    writeFileSync(join(bin, 'tmux'), `#!/bin/sh\necho "$@" >> ${join(dir, 'tmux.calls')}\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'pgrep'), `#!/bin/sh\necho "$@" >> ${join(dir, 'pgrep.calls')}\necho ${catcher.pid}\necho ${plain.pid}\n`, { mode: 0o755 })
    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir,
      AGENT_HUB_SETTINGS: join(dir, 'state', 'settings.json'),
      XDG_CONFIG_HOME: join(dir, 'config'),
      GHOSTTY_LAYOUT_SOCKET: 'keybinds-test-layout',
    }
    const keybinds = join(fileURLToPath(new URL('.', import.meta.url)), 'keybinds.ts')
    const apply = (values: KeyValues) =>
      spawnSync(process.execPath, ['--input-type=module', '-e', `(await import(process.argv[1])).apply(JSON.parse(process.argv[2]))`, keybinds, JSON.stringify(values)], {
        env,
        encoding: 'utf8',
      })
    // Only your own Ghosttys: another user's would refuse the signal.
    const pgrepCall = `-u ${process.getuid?.()} -x ghostty\n`
    const moved = { ...defaults(), 'keys.newTab': 'ctrl+shift+y' }
    const r = apply(moved)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(join(dir, 'state', 'keys.tmux.conf'), 'utf8'), tmuxConf(moved, CONF))
    assert.equal(readFileSync(join(dir, 'config', 'ghostty', 'keys.local.ghostty'), 'utf8'), ghosttyConf(moved))
    assert.equal(readFileSync(join(dir, 'tmux.calls'), 'utf8'), `-L keybinds-test-layout source-file ${join(dir, 'state', 'keys.tmux.conf')}\n`)
    assert.equal(readFileSync(join(dir, 'pgrep.calls'), 'utf8'), pgrepCall)
    for (const end = Date.now() + 3000; !existsSync(got) && Date.now() < end; ) await new Promise(r => setTimeout(r, 20))
    assert.equal(readFileSync(got, 'utf8'), 'yes')
    assert.equal(plain.exitCode, null, 'the one that doesn’t catch SIGUSR2 is left alone')
    // The same values again: the Ghostty file is unchanged, so no pgrep and no signal.
    assert.equal(apply(moved).status, 0)
    assert.equal(readFileSync(join(dir, 'pgrep.calls'), 'utf8'), pgrepCall)
    assert.equal(readFileSync(join(dir, 'tmux.calls'), 'utf8').split('\n').filter(Boolean).length, 2)
  } finally {
    catcher.kill('SIGKILL')
    plain.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply logs a tmux that refuses the file, but not one with no layout server yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keybinds-test-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  try {
    // pgrep finds no Ghostty, so nothing is signalled.
    writeFileSync(join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const keybinds = join(fileURLToPath(new URL('.', import.meta.url)), 'keybinds.ts')
    const logs = join(dir, 'logs')
    const apply = (stderr: string) => {
      writeFileSync(join(bin, 'tmux'), `#!/bin/sh\necho '${stderr}' >&2\nexit 1\n`, { mode: 0o755 })
      return spawnSync(process.execPath, ['--input-type=module', '-e', `(await import(process.argv[1])).apply({}, { ghostty: false })`, keybinds], {
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, AGENT_HUB_SETTINGS: join(dir, 'state', 'settings.json'), AGENT_HUB_LOG_DIR: logs },
        encoding: 'utf8',
      })
    }
    const sourced = () => (existsSync(join(logs, 'settings.log')) ? readFileSync(join(logs, 'settings.log'), 'utf8') : '')
    assert.equal(apply('no server running on /tmp/tmux-1000/ghostty-layout').status, 0)
    assert.doesNotMatch(sourced(), /keys not sourced/)
    const r = apply('keys.tmux.conf:3: unknown command: bnid')
    assert.equal(r.status, 0, r.stderr)
    assert.match(sourced(), /ERROR settings: keys not sourced \{.*"exit":1.*"err":"keys\.tmux\.conf:3: unknown command: bnid"/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply logs a pgrep that fails other than by finding no Ghostty, and signals none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keybinds-test-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  try {
    writeFileSync(join(bin, 'tmux'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(join(bin, 'pgrep'), '#!/bin/sh\necho "pgrep: bad pattern" >&2\nexit 2\n', { mode: 0o755 })
    const keybinds = join(fileURLToPath(new URL('.', import.meta.url)), 'keybinds.ts')
    const logs = join(dir, 'logs')
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `(await import(process.argv[1])).apply(JSON.parse(process.argv[2]))`, keybinds, JSON.stringify({ 'keys.newTab': 'ctrl+shift+y' })], {
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, AGENT_HUB_SETTINGS: join(dir, 'state', 'settings.json'), XDG_CONFIG_HOME: join(dir, 'config'), AGENT_HUB_LOG_DIR: logs },
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(readFileSync(join(logs, 'settings.log'), 'utf8'), /WARN settings: ghostty processes not listed \{.*"exit":2/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
