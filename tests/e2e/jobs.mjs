import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from '../../backend/core/json.ts'
import { withLockSync } from '../../backend/core/lock.ts'

/** @typedef {{ kind: string, id: string, sessionId: string, name?: string, nameSource?: string, cwd: string, startedAt: number, pid?: number, state?: string }} FakeJob */

/** @param {string} root @param {FakeJob[]} jobs @param {FakeJob[]} [before] */
export function saveJobs(root, jobs, before = []) {
  const was = new Map(before.map(j => [j.id, JSON.stringify(j)]))
  for (const j of jobs) j.state ??= j.pid ? 'working' : 'blocked'
  writeAtomic(join(root, 'jobs.json'), JSON.stringify(jobs))
  for (const j of jobs) {
    if (was.get(j.id) === JSON.stringify(j)) continue
    mkdirSync(join(root, 'claude', 'jobs', j.id), { recursive: true })
    writeAtomic(join(root, 'claude', 'jobs', j.id, 'state.json'), JSON.stringify({ state: j.state, sessionId: j.sessionId, name: j.name, nameSource: j.nameSource, cwd: j.cwd, createdAt: new Date(j.startedAt).toISOString(), updatedAt: new Date().toISOString() }))
  }
  const kept = new Set(jobs.map(j => j.id))
  for (const j of before) if (!kept.has(j.id)) rmSync(join(root, 'claude', 'jobs', j.id), { recursive: true, force: true })
}

/**
 * @template T
 * @param {string} root
 * @param {(jobs: FakeJob[]) => T} change
 * @returns {T}
 */
export function changeJobs(root, change) {
  const file = join(root, 'jobs.json')
  return withLockSync(`${file}.lock`, { staleMs: 10_000 }, () => {
    const text = readFileSync(file, 'utf8')
    const jobs = JSON.parse(text)
    const result = change(jobs)
    saveJobs(root, jobs, JSON.parse(text))
    return result
  })
}
