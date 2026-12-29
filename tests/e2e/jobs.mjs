import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from '../../backend/core/json.ts'
import { withLockSync } from '../../backend/core/lock.ts'

/**
 * @template T
 * @param {string} root
 * @param {(jobs: any[]) => T} change
 * @returns {T}
 */
export function changeJobs(root, change) {
  const file = join(root, 'jobs.json')
  return withLockSync(`${file}.lock`, { staleMs: 10_000 }, () => {
    const jobs = JSON.parse(readFileSync(file, 'utf8'))
    const result = change(jobs)
    writeAtomic(file, JSON.stringify(jobs))
    return result
  })
}
