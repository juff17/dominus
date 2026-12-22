import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { startedAt } from '../../core/procfs.ts'
import { hookedSessions } from '../sessions.ts'
import { antigravity } from './antigravity.ts'
import { type RecordWorld, recordSession } from './record.ts'

const stat = (comm: string, ppid: number, start = 500) => `9 (${comm}) S ${ppid} ${Array.from({ length: 17 }, () => 0).join(' ')} ${start} 0 0`
const event = (hookEventName: string, o: Record<string, unknown> = {}) => ({ hookEventName, conversationId: 'c-1', workspacePaths: ['/p/app'], ...o })

function world(o: Partial<RecordWorld> = {}) {
  const said: string[] = []
  const procs: Record<number, string> = { 30: stat('node', 20), 20: stat('sh', 10), 10: stat('agy', 1) }
  const w: RecordWorld = {
    dir: join(mkdtempSync(join(tmpdir(), 'record-test-')), 'sessions'),
    now: () => 9000,
    stat: pid => procs[pid] ?? stat('init', 0),
    argv: () => ['agy'],
    bornAt: () => 1000,
    isAlive: () => true,
    log: { debug: () => {}, warn: m => void said.push(m) },
    ...o,
  }
  return { w, said, file: join(w.dir, '10.json'), read: () => JSON.parse(readFileSync(join(w.dir, '10.json'), 'utf8')) }
}

test('a hook records its session under the agent’s own process, found above the shell that ran it', () => {
  const { w, read } = world()
  assert.equal(recordSession(antigravity, event('PreInvocation'), 30, '%4', w), true)
  assert.deepEqual(read(), { sessionId: 'c-1', cwd: '/p/app', status: 'busy', coder: 'antigravity', pid: 10, procStart: '500', startedAt: 1000, statusUpdatedAt: 9000, tmux: '%4' })
})

test('the file is written only when something changed, and keeps when the session began', () => {
  let now = 9000
  const { w, read } = world({ now: () => now })
  recordSession(antigravity, event('PreInvocation'), 30, '', w)
  now = 12_000
  assert.equal(recordSession(antigravity, event('PreInvocation'), 30, '', w), false)
  assert.equal(read().statusUpdatedAt, 9000)
  assert.equal(recordSession(antigravity, event('Stop'), 30, '', w), true)
  assert.deepEqual([read().status, read().statusUpdatedAt, read().startedAt], ['idle', 12_000, 1000])
})

test('a one-shot run is marked, so the board leaves it out', () => {
  const { w, read } = world({ argv: () => ['agy', '-p', 'hi'] })
  recordSession(antigravity, event('PreInvocation'), 30, '', w)
  assert.equal(read().entrypoint, 'sdk-cli')
})

test('a hook that no agent process runs records nothing and says so', () => {
  const { w, said, file } = world({ stat: () => stat('zsh', 1) })
  assert.equal(recordSession(antigravity, event('Stop'), 30, '', w), false)
  assert.equal(existsSync(file), false)
  assert.deepEqual(said, ['agent process not found'])
})

test('a new session clears the files of agents that ended', () => {
  const { w } = world({ isAlive: pid => pid !== 77 })
  recordSession(antigravity, event('Stop'), 30, '', w)
  writeFileSync(join(w.dir, '77.json'), '{}')
  writeFileSync(join(w.dir, '78.json'), '{}')
  recordSession(antigravity, event('Stop', { conversationId: 'c-2' }), 30, '', w)
  assert.deepEqual([existsSync(join(w.dir, '77.json')), existsSync(join(w.dir, '78.json'))], [false, true])
})

test('the board takes a recorded session only from the agent’s program, and never one that claims a Claude session', () => {
  const { w } = world()
  recordSession(antigravity, event('Stop'), 30, '', w)
  const ids = (claude: { sessionId: string; pid: number }[], comm = 'agy') => hookedSessions(w.dir, claude.map(c => ({ ...c, cwd: '/p' })), () => stat(comm, 1)).map(s => s.sessionId)
  assert.deepEqual(ids([]), ['c-1'])
  assert.deepEqual(ids([], 'bash'), [], 'another program with that pid')
  assert.deepEqual(ids([{ sessionId: 'c-1', pid: 99 }]), [], 'a Claude session’s id')
  assert.deepEqual(ids([{ sessionId: 'x', pid: 10 }]), [], 'a Claude session’s pid')
})

test('an agent that ends while the board reads it is left out, and the read goes on', () => {
  const { w } = world()
  recordSession(antigravity, event('Stop'), 30, '', w)
  let reads = 0
  const ends = () => {
    if (reads++) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    return stat('agy', 1)
  }
  assert.deepEqual(hookedSessions(w.dir, [], ends), [])
  assert.equal(reads, 2)
})

test('a process’s start is its ticks after boot, taken from now', () => {
  assert.equal(startedAt(stat('agy', 1, 500), 100_000, '65.00 10.00'), 40_000)
})
