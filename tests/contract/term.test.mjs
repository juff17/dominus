// Contract: Ctrl+Shift+T in a background agent's session (bin/ghostty-term)
// gives each agent one terminal, kept by its job id. It is made once, shown
// again after Esc hides it, and once it's a workspace tab the popup shows
// that tab rather than a new shell. The tab server is a real tmux on the
// sandbox's socket, and the popup's client a real one in a pane there; the
// layout server is a stub that records what it was asked and answers as a
// hub pane running `ghostty-hub attach <job>` would.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { BIN, CONF, sandbox } from '../harness.mjs'
import { needs, stubDir } from '../fixtures/shell/lib.mjs'

const skip = needs('tmux')
const realTmux = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim()

// Only the layout socket is stubbed; every other tmux is the real one.
const TMUX = `#!/bin/sh
if [ "$2" != "$GHOSTTY_LAYOUT_SOCKET" ]; then exec ${realTmux} "$@"; fi
shift 4
echo "$*" >> "$LAYOUT_LOG"
case "$*" in
  *client_session*) echo "layout-$STUB_WIN" ;;
  *pane_start_command*) echo "ghostty-hub attach $STUB_JOB" ;;
esac
exit 0
`

let box, dir, log
const tabs = (...args) => {
  const r = spawnSync(realTmux, ['-L', box.env.AGENT_HUB_TABS_SOCKET, '-f', join(CONF, 'tmux.conf'), ...args], { env: box.env, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}
// "<session> <active>" for each session holding the window.
const windowsOf = id =>
  (tabs('list-windows', '-a', '-F', '#{window_id} #{session_name} #{window_active}') ?? '')
    .split('\n')
    .filter(l => l.startsWith(`${id} `))
    .map(l => l.split(' ').slice(1).join(' '))
    .sort()
const layoutCalls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
// Waits on the tab server's state, never a set time: with the other suites
// running beside it, a popup can take seconds to attach or close.
function until(what, ok, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; sleep(50)) if (ok()) return
  assert.fail(`timed out waiting for ${what}`)
}

function term(args, win = 1, job = 'job-1', input = '') {
  const r = spawnSync('bash', [join(BIN, 'ghostty-term'), ...args], {
    env: { ...box.env, LAYOUT_LOG: log, STUB_WIN: String(win), STUB_JOB: job },
    encoding: 'utf8',
    input,
    timeout: 20000,
  })
  const logged = join(box.env.AGENT_HUB_LOG_DIR, 'term.log')
  assert.equal(r.status, 0, `${r.stderr}${existsSync(logged) ? readFileSync(logged, 'utf8') : ''}`)
}
const press = (win, job) => term(['client-1', '%5'], win, job)

// What the popup runs, in a pane of a session of its own, then Esc
// (detach-client). A session made detached needs destroy-unattached off in
// the same command, or the tab server ends it at once.
const attached = name => tabs('display', '-p', '-t', `=${name}:`, '#{session_attached}')
function popup(name, whileOpen = () => {}) {
  const cmd = `env AGENT_HUB_TABS_SOCKET=${box.env.AGENT_HUB_TABS_SOCKET} bash ${join(BIN, 'ghostty-term')} --attach ${name}`
  assert.notEqual(tabs('new-session', '-d', '-s', 'popup', '-x', '100', '-y', '30', cmd, ';', 'set', '-t', '=popup:', 'destroy-unattached', 'off'), null)
  until('the popup to attach', () => attached(name) === '1')
  whileOpen()
  tabs('detach-client', '-s', `=${name}`)
  until('the popup to close', () => tabs('has-session', '-t', '=popup') === null)
}

// A stand-in dominusd in its own process, since the script runs with
// spawnSync: it lists the one agent, a background job in `dir`.
const FAKE_DOMINUSD = `
const [sock, body] = process.argv.slice(1)
require('node:http').createServer((req, res) => {
  res.writeHead(req.url === '/v1/agents' ? 200 : 404, { 'content-type': 'application/json' })
  res.end(req.url === '/v1/agents' ? body : '{}')
}).listen(sock, () => console.log('listening'))
`
let dominusd

before(async () => {
  if (skip) return
  box = sandbox('term')
  box.env.AGENT_HUB_LOG_DIR = join(box.root, 'logs')
  box.env.SHELL = '/bin/sh'
  log = join(box.root, 'layout.log')
  chmodSync(box.write(join(stubDir(box), 'tmux'), TMUX), 0o755)
  dir = join(box.home, 'repo')
  mkdirSync(dir)
  mkdirSync(join(box.runtime, 'agent-hub'), { recursive: true })
  dominusd = spawn(process.execPath, ['-e', FAKE_DOMINUSD, join(box.runtime, 'agent-hub', 'api.sock'), JSON.stringify({ agents: [{ jobId: 'job-1', cwd: dir }] })])
  await new Promise((resolve, reject) => {
    dominusd.stdout.once('data', resolve)
    dominusd.once('exit', code => reject(new Error(`fake dominusd exited ${code}`)))
  })
  // Two windows' workspaces, without the Ghostty window each would have
  // attached, so each must outlive having no client.
  for (const n of [1, 2]) {
    tabs('new-session', '-d', '-s', `ghostty-${n}`, ';', 'set', '-t', `=ghostty-${n}:`, 'destroy-unattached', 'off')
    assert.equal(tabs('show', '-v', '-t', `=ghostty-${n}:`, 'destroy-unattached'), 'off', `ghostty-${n} is there to stay`)
  }
})
after(() => {
  dominusd?.kill()
  box?.cleanup()
})

let wid
test('the first Ctrl+Shift+T makes the agent’s terminal in its folder, and Esc only hides it', { skip }, () => {
  press()
  wid = tabs('display', '-p', '-t', '=term-job-1:', '#{window_id}')
  assert.match(wid ?? '', /^@\d+$/)
  assert.equal(tabs('display', '-p', '-t', '=term-job-1:', '#{@term_agent}|#{@term_win}|#{session_path}'), `job-1|1|${dir}`)
  assert.equal(tabs('show', '-v', '-t', '=term-job-1:', 'key-table'), 'popterm')
  const calls = layoutCalls()
  assert.match(calls, /display-popup .*-T {2}Terminal · ~\/repo · esc hides it · ctrl\+shift\+t moves it to a new tab .*ghostty-term --attach term-job-1 $/m)
  // Nothing is attached once the popup is gone, so the key is read again.
  assert.match(calls, /^set -su user-keys\[0\]$/m)
  assert.match(calls.trim().split('\n').at(-1) ?? '', /^set -s user-keys\[0\] /)
  popup('term-job-1')
  assert.deepEqual(windowsOf(wid), ['term-job-1 1'])
  assert.equal(attached('term-job-1'), '0')
})

test('Ctrl+Shift+T on the same agent shows the same terminal, not a new one', { skip }, () => {
  press()
  assert.deepEqual(windowsOf(wid), ['term-job-1 1'])
  assert.equal((tabs('list-sessions', '-F', '#{session_name}') ?? '').split('\n').filter(s => s.startsWith('term-')).length, 1)
})

test('the terminal takes a drag, a double or triple click and the wheel, and its copies reach Ghostty', { skip }, () => {
  // The root table's mouse keys never reach popterm: without its own, the
  // shell got them and nothing could be selected or scrolled.
  const keys = tabs('list-keys', '-T', 'popterm') ?? ''
  for (const key of ['MouseDrag1Pane', 'DoubleClick1Pane', 'TripleClick1Pane', 'WheelUpPane', 'MouseDown2Pane']) assert.match(keys, new RegExp(`popterm +${key} `), key)
  assert.match(keys, /MouseDrag1Pane .*copy-mode -M/)
  // tmux drops the clipboard sequence a popup sends, so its copies go
  // through the layout client it shows on; a tab's go out as before.
  assert.equal(tabs('display', '-p', '-t', '=term-job-1:', '#{@term_client}'), 'client-1')
  assert.match(tabs('display', '-p', '-t', '=term-job-1:', '#{E:@term_copy}') ?? '', /ghostty-term' --copy 'client-1'$/)
  assert.equal(tabs('display', '-p', '-t', '=ghostty-1:', '#{E:@term_copy}'), '')
  term(['--copy', 'client-1'], 1, 'job-1', 'copied text')
  assert.match(layoutCalls(), /^load-buffer -w -t client-1 -$/m)
})

test('another agent has a terminal of its own', { skip }, () => {
  press(1, 'job-2')
  const other = tabs('display', '-p', '-t', '=term-job-2:', '#{window_id}')
  assert.ok(other && other !== wid)
  tabs('kill-session', '-t', '=term-job-2')
})

test('Ctrl+Shift+T in the popup makes it a tab of this window’s workspace', { skip }, () => {
  term(['--tab', 'term-job-1'])
  assert.deepEqual(windowsOf(wid), ['ghostty-1 1'])
  assert.equal(tabs('has-session', '-t', '=term-job-1'), null)
  assert.match(layoutCalls(), /^select-window -t =layout-1:work$/m)
})

test('once it’s a tab, Ctrl+Shift+T on the agent shows that tab, and closing the popup leaves it there', { skip }, () => {
  press()
  assert.deepEqual(windowsOf(wid), ['ghostty-1 1', 'term-job-1 1'])
  assert.equal(tabs('display', '-p', '-t', '=term-job-1:', '#{session_windows}'), '1')
  assert.match(layoutCalls(), /-T {2}Terminal · ~\/repo · esc hides it · ctrl\+shift\+t goes to its tab /)
  // The popup's attach turns it back on just after attaching, so that's waited for.
  popup('term-job-1', () => until('the linked session to end with its popup', () => tabs('show', '-v', '-t', '=term-job-1:', 'destroy-unattached') === ''))
  until('the link to go', () => tabs('has-session', '-t', '=term-job-1') === null)
  assert.deepEqual(windowsOf(wid), ['ghostty-1 1'])
  // Ctrl+Shift+T in it goes to the tab it already is.
  press()
  tabs('select-window', '-t', '=ghostty-1:1')
  term(['--tab', 'term-job-1'])
  assert.deepEqual(windowsOf(wid), ['ghostty-1 1'])
  assert.equal(tabs('has-session', '-t', '=term-job-1'), null)
})

test('from another window, Ctrl+Shift+T in the popup brings the tab there, keeping its old workspace open', { skip }, () => {
  press(2)
  term(['--tab', 'term-job-1'], 2)
  assert.deepEqual(windowsOf(wid), ['ghostty-2 1'])
  assert.equal(tabs('display', '-p', '-t', '=ghostty-1:', '#{session_windows}'), '1')
  // Now the only tab of window 2: taking it back to window 1 leaves window 2 a new one.
  const first = (tabs('list-windows', '-t', '=ghostty-2', '-F', '#{window_id}') ?? '').split('\n').find(w => w !== wid)
  tabs('kill-window', '-t', first)
  press(1)
  term(['--tab', 'term-job-1'], 1)
  assert.deepEqual(windowsOf(wid), ['ghostty-1 1'])
  assert.equal(tabs('display', '-p', '-t', '=ghostty-2:', '#{session_windows}'), '1')
})
