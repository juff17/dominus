import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { mcpSessions, processStart } from './mcp-sessions.ts'

test('a token names the one process it was made for, and only for the dominusd that made it', () => {
  const starts = new Map([
    [10, '500'],
    [11, '500'],
  ])
  const startOf = (pid: number) => starts.get(pid) ?? null
  const s = mcpSessions(startOf)
  const token = s.tokenFor(10) ?? ''
  assert.equal(s.pidOf(`Bearer ${token}`), 10)
  assert.equal(s.tokenFor(10), token)
  assert.equal(s.tokenFor(99), null)
  const forged = [token.replace(/^10/, '11'), token.replace('.500.', '.501.'), token.slice(0, -1), `${token}x`]
  for (const bad of [undefined, '', token, 'Bearer ', `Basic ${token}`, ...forged.map(f => `Bearer ${f}`)]) assert.equal(s.pidOf(bad), null, String(bad))
  assert.equal(mcpSessions(startOf).pidOf(`Bearer ${token}`), null)
})

test('a token dies with its process, even when the pid is used again', () => {
  const starts = new Map([[10, '500']])
  const s = mcpSessions(pid => starts.get(pid) ?? null)
  assert.equal(s.inUse(), false)
  const token = `Bearer ${s.tokenFor(10)}`
  assert.equal(s.inUse(), true)
  starts.set(10, '900')
  assert.deepEqual([s.pidOf(token), s.inUse()], [null, false])
})

test('the next dominusd still counts the sessions connected to the one before, until their processes end', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mcp-sessions-')), 'mcp-sessions.json')
  const starts = new Map([
    [10, '500'],
    [11, '600'],
  ])
  const startOf = (pid: number) => starts.get(pid) ?? null
  const before = mcpSessions(startOf, file)
  const token = `Bearer ${before.tokenFor(10)}`
  before.tokenFor(11)
  const next = mcpSessions(startOf, file)
  assert.deepEqual([next.inUse(), next.pidOf(token)], [true, null], 'kept up, though the old token is refused')
  starts.set(10, '900')
  assert.equal(next.inUse(), true, 'the other one still runs')
  starts.delete(11)
  assert.equal(next.inUse(), false)
  assert.equal(mcpSessions(startOf, file).inUse(), false, 'a pid used again is not the session that was saved')
  writeFileSync(file, '{ broken')
  const after = mcpSessions(startOf, file)
  assert.equal(after.inUse(), false)
  after.tokenFor(10)
  assert.equal(mcpSessions(startOf, file).inUse(), true)
  assert.deepEqual(readdirSync(dirname(file)).filter(f => f.includes('.broken-')).map(f => readFileSync(join(dirname(file), f), 'utf8')), ['{ broken'])
})

test('a running process has a start, an ended one does not', async () => {
  assert.match(processStart(process.pid) ?? '', /^\d+$/)
  const child = spawn('true')
  await once(child, 'exit')
  assert.equal(processStart(child.pid ?? 0), null)
})
