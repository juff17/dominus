import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'clients-'))
after(() => rmSync(home, { recursive: true, force: true }))
const program = (name: string): string => {
  const path = join(home, 'bin', name)
  writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 })
  return path
}
mkdirSync(join(home, 'bin'))
program('tmux')
Object.assign(process.env, { HOME: home, XDG_RUNTIME_DIR: home, XDG_STATE_HOME: home, AGENT_HUB_LOG_DIR: join(home, 'logs'), CLAUDE_CONFIG_DIR: join(home, '.claude'), PATH: `${join(home, 'bin')}:${process.env.PATH}` })
const { agentClients } = await import('./clients.ts')
const { listHostJobs } = await import('./coders/jobs.ts')
const { JOBS_DIR } = await import('../core/paths.ts')
const { logger } = await import('../core/log.ts')

test('a claude program that moves while dominusd runs is used by the next start and the next command', async () => {
  const log = logger('dominusd')
  const clients = agentClients(log)
  const programs: Record<string, string> = {}
  const uses = async (id: string) => {
    const path = program(id)
    process.env.AGENT_HUB_CLAUDE = path
    const { err, jobId } = await clients.start({ coder: 'claude', cwd: home, name: id, argv: ['claude', '--bg', 'hi'] }, home, { id, kind: 'agent', again: async () => ({ isOk: true, message: '' }) })
    assert.equal(err, '')
    programs[id] = listHostJobs(JOBS_DIR, log).find(j => j.id === jobId)?.program ?? ''
    assert.deepEqual([clients.claude(), programs[id]], [path, path])
  }
  await uses('old')
  await uses('new')
  assert.notEqual(programs.old, programs.new)
})
