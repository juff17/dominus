import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { BIN, GHOSTTY, sandbox } from '../harness.mjs'
import { needs } from '../fixtures/shell/lib.mjs'

const skip = needs('tmux')

let box, dir
const tabs = (...args) => {
  const r = spawnSync('tmux', ['-L', box.env.AGENT_HUB_TABS_SOCKET, ...args], { env: box.env, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}
const sessions = () => (tabs('list-sessions', '-F', '#{session_name}') ?? '').split('\n').filter(Boolean).sort()
const sessionsOf = id =>
  (tabs('list-windows', '-a', '-F', '#{window_id} #{session_name}') ?? '')
    .split('\n')
    .filter(l => l.startsWith(`${id} `))
    .map(l => l.split(' ')[1])
    .sort()
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
function until(what, ok, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; sleep(50)) if (ok()) return
  assert.fail(`timed out waiting for ${what}`)
}

function open(agent, view) {
  const cmd = `env AGENT_HUB_TABS_SOCKET=${box.env.AGENT_HUB_TABS_SOCKET} AGENT_HUB_LOG_DIR=${box.env.AGENT_HUB_LOG_DIR} bash ${join(BIN, 'dominus-term')} ${agent} ${dir} ${view}`
  assert.notEqual(tabs('new-session', '-d', '-s', `hold-${view}`, '-x', '100', '-y', '30', cmd, ';', 'set', '-t', `=hold-${view}:`, 'destroy-unattached', 'off'), null)
  until(`${view} to attach`, () => tabs('display', '-p', '-t', `=${view}:`, '#{session_attached}') === '1')
  return () => {
    tabs('kill-session', '-t', `=hold-${view}`)
    until(`${view} to end with its terminal`, () => tabs('has-session', '-t', `=${view}`) === null)
  }
}

before(() => {
  if (skip) return
  box = sandbox('term')
  box.env.AGENT_HUB_LOG_DIR = join(box.root, 'logs')
  box.env.SHELL = '/bin/sh'
  dir = join(box.home, 'repo')
  mkdirSync(dir)
  tabs('new-session', '-d', '-s', 'ghostty-1', ';', 'set', '-t', '=ghostty-1:', 'destroy-unattached', 'off')
  tabs('set', '-g', 'destroy-unattached', 'on')
})
after(() => box?.cleanup())

let wid
test('the first open makes the agent’s terminal in its folder; letting go leaves its shell', { skip }, () => {
  const close = open('job-1', 'desk-a')
  wid = tabs('display', '-p', '-t', '=term-job-1:', '#{window_id}')
  assert.match(wid ?? '', /^@\d+$/)
  assert.equal(tabs('display', '-p', '-t', '=term-job-1:', '#{@term_agent}|#{session_path}'), `job-1|${dir}`)
  assert.equal(tabs('display', '-p', '-t', '=desk-a:', '#{status}'), 'off')
  close()
  assert.deepEqual(sessionsOf(wid), ['term-job-1'])
})

test('opening it again shows the same terminal, not a new one', { skip }, () => {
  const close = open('job-1', 'desk-b')
  assert.deepEqual(sessionsOf(wid), ['desk-b', 'term-job-1'])
  close()
  assert.equal(sessions().filter(s => s.startsWith('term-')).length, 1)
})

test('another agent has a terminal of its own', { skip }, () => {
  const close = open('job-2', 'desk-c')
  const other = tabs('display', '-p', '-t', '=term-job-2:', '#{window_id}')
  assert.ok(other && other !== wid)
  close()
  tabs('kill-session', '-t', '=term-job-2')
})

test('once moved to a Ghostty tab, opening it shows that tab, and letting go leaves it there', { skip }, () => {
  tabs('link-window', '-s', wid, '-t', '=ghostty-1:')
  tabs('kill-session', '-t', '=term-job-1')
  assert.deepEqual(sessionsOf(wid), ['ghostty-1'])
  const close = open('job-1', 'desk-d')
  assert.deepEqual(sessionsOf(wid), ['desk-d', 'ghostty-1', 'term-job-1'])
  assert.equal(tabs('display', '-p', '-t', '=term-job-1:', '#{session_windows}'), '1')
  close()
  assert.ok(sessionsOf(wid).includes('ghostty-1'), 'the tab stays in the workspace')
})

test('closing a tab that is gone leaves the active tab open, since tmux resolves a missing window id to the active one', { skip }, () => {
  tabs('new-session', '-d', '-s', 'ghostty-gone', ';', 'set', '-t', '=ghostty-gone:', 'destroy-unattached', 'off')
  const active = tabs('display', '-p', '-t', '=ghostty-gone:', '#{window_id}')
  const gone = tabs('new-window', '-d', '-P', '-F', '#{window_id}', '-t', '=ghostty-gone:')
  assert.match(gone ?? '', /^@\d+$/)
  tabs('kill-window', '-t', gone)
  const r = spawnSync('bash', ['-c', 'source "$1"; close_tab "$2" "$3"', 'bash', join(GHOSTTY, 'bin', 'lib', 'workspace.sh'), 'ghostty-gone', gone ?? ''], { env: box.env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(
    (tabs('list-windows', '-t', '=ghostty-gone', '-F', '#{window_id}') ?? '').split('\n'),
    [active],
    'close_tab closed the active tab when it was given a tab that is gone. Look the tab up in list-windows, not display -t, because tmux resolves a missing window id to the session’s active window.',
  )
  tabs('kill-session', '-t', '=ghostty-gone')
})
