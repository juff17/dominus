import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { file } from '../core/contract.ts'
import { isRecord, readJsonFile, records, str, writeAtomic } from '../core/json.ts'
import { errCode, errorMessage, logger } from '../core/log.ts'
import type { Agent } from './classify.ts'

const log = logger('environments')

export const TEST_ENV = 'DOMINUS_TEST_ENV'
export type Value = { name: string; value: string; isSecret: boolean }
type TestEnv = { name: string; values: Value[] }
export type TestRun = { env: Record<string, string>; claim: (jobId: string) => void; drop: () => void }

const RUN = /^[0-9a-f]{16}$/
const UNCLAIMED_MS = 24 * 3600 * 1000
const MISSES = 3

const testEnvsDir = (): string => file('testEnvs')

const quoted = (value: string): string => {
  const quote = ["'", '`', '"'].find(q => !value.includes(q)) ?? "'"
  return `${quote}${value}${quote}`
}
export const secretLines = (values: readonly Value[]): string =>
  values
    .filter(v => v.isSecret)
    .map(v => `${v.name}=${quoted(v.value)}\n`)
    .join('')

export function openTestRun(testEnv: TestEnv, root = testEnvsDir()): TestRun {
  const dir = join(root, randomBytes(8).toString('hex'))
  const drop = () => rmSync(dir, { recursive: true, force: true })
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeAtomic(join(dir, 'values.json'), `${JSON.stringify({ name: testEnv.name, values: testEnv.values })}\n`, 0o600)
    writeAtomic(join(dir, 'secrets.env'), secretLines(testEnv.values), 0o600)
  } catch (err) {
    drop()
    throw err
  }
  return {
    env: { [TEST_ENV]: dir, PLAYWRIGHT_MCP_SECRETS_FILE: join(dir, 'secrets.env') },
    claim: jobId => writeAtomic(join(dir, 'job.json'), `${JSON.stringify({ jobId })}\n`, 0o600),
    drop,
  }
}

export function readTestEnv(dir: string): TestEnv | null {
  const v = readJsonFile(join(dir, 'values.json'), log, 'test environment unreadable')
  if (!isRecord(v)) return null
  return { name: str(v.name), values: records(v.values).map(x => ({ name: str(x.name), value: str(x.value), isSecret: x.isSecret === true })) }
}

export function testRunSweeper(root = testEnvsDir(), now: () => number = Date.now): (agents: readonly Pick<Agent, 'jobId'>[]) => number {
  const misses = new Map<string, number>()
  return agents => {
    let names: string[]
    try {
      names = readdirSync(root).filter(n => RUN.test(n))
    } catch (err) {
      if (errCode(err) !== 'ENOENT') log.warn('test environments not listed', { path: root, err: errorMessage(err) })
      return 0
    }
    const jobs = new Set(agents.map(a => a.jobId).filter(Boolean))
    let removed = 0
    for (const name of names) {
      const dir = join(root, name)
      try {
        const claim = readJsonFile(join(dir, 'job.json'), log, 'test environment claim unreadable')
        const jobId = isRecord(claim) ? str(claim.jobId) : ''
        const isOver = jobId ? !jobs.has(jobId) : now() - statSync(dir).mtimeMs > UNCLAIMED_MS
        const n = isOver ? (misses.get(name) ?? 0) + 1 : 0
        misses.set(name, n)
        if (n < MISSES) continue
        rmSync(dir, { recursive: true, force: true })
        misses.delete(name)
        removed++
        log.info('test environment removed', { id: name, job: jobId })
      } catch (err) {
        log.warn('test environment not removed', { id: name, err: errorMessage(err) })
      }
    }
    return removed
  }
}
