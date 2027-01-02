import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'

import { file } from '../core/contract.ts'
import { isRecord, readJsonFile, records, str, writeAtomic } from '../core/json.ts'
import { errCode, errorMessage, logger } from '../core/log.ts'
import type { Agent } from './classify.ts'

const log = logger('environments')

export const TEST_ENV = 'DOMINUS_TEST_ENV'
export const SECRETS_ENV = 'PLAYWRIGHT_MCP_SECRETS_FILE'
export type Value = { name: string; value: string; isSecret: boolean }
type TestEnv = { name: string; values: Value[] }
export type TestRun = { env: Record<string, string>; claim: (jobId: string) => void; drop: () => void }
export type Owner = Pick<Agent, 'id' | 'jobId'>
type Place = { runs: string; slots: string }

const RUN = /^[0-9a-f]{16}$/
const DAY = 24 * 3600 * 1000
const SLOT_KEEP_MS = 90 * DAY
const MISSES = 3
const SECRETS = 'secrets.env'

const here = (): Place => ({ runs: file('testEnvs'), slots: file('testEnvSlots') })
const freshId = (): string => randomBytes(8).toString('hex')

export const testEnvDir = (id: string, at = here()): string | null => (RUN.test(id) ? join(at.runs, id) : null)

const quoted = (value: string): string => {
  const quote = ["'", '`', '"'].find(q => !value.includes(q)) ?? "'"
  return `${quote}${value}${quote}`
}
export const secretLines = (values: readonly Value[]): string =>
  values
    .filter(v => v.isSecret)
    .map(v => `${v.name}=${quoted(v.value)}\n`)
    .join('')

const claimIn = (dir: string, jobId: string): void => writeAtomic(join(dir, 'job.json'), `${JSON.stringify({ jobId })}\n`, 0o600)
function claimOf(dir: string): string {
  const v = readJsonFile(join(dir, 'job.json'), log, 'test environment claim unreadable')
  return isRecord(v) ? str(v.jobId) : ''
}

function idsIn(root: string): string[] {
  try {
    return readdirSync(root).filter(n => RUN.test(n))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('test environments not listed', { path: root, err: errorMessage(err) })
    return []
  }
}

function fill(dir: string, testEnv: TestEnv): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeAtomic(join(dir, 'values.json'), `${JSON.stringify({ name: testEnv.name, values: testEnv.values })}\n`, 0o600)
  writeAtomic(join(dir, SECRETS), secretLines(testEnv.values), 0o600)
}

function pointAt(slot: string, dir: string): void {
  const next = join(slot, `${freshId()}.tmp`)
  symlinkSync(join(dir, SECRETS), next)
  renameSync(next, join(slot, SECRETS))
}

function dropEarlier(jobId: string, newest: string, at: Place): void {
  for (const root of [at.runs, at.slots]) for (const id of idsIn(root)) if (id !== newest && claimOf(join(root, id)) === jobId) rmSync(join(root, id), { recursive: true, force: true })
}

export function openTestRun(testEnv: TestEnv | null, at = here()): TestRun {
  const id = freshId()
  const dir = join(at.runs, id)
  const slot = join(at.slots, id)
  const drop = () => {
    for (const d of [dir, slot]) rmSync(d, { recursive: true, force: true })
  }
  try {
    mkdirSync(slot, { recursive: true, mode: 0o700 })
    if (testEnv) {
      fill(dir, testEnv)
      pointAt(slot, dir)
    } else writeAtomic(join(slot, SECRETS), '', 0o600)
  } catch (err) {
    drop()
    throw err
  }
  return {
    env: { [TEST_ENV]: dir, [SECRETS_ENV]: join(slot, SECRETS) },
    claim: jobId => {
      claimIn(slot, jobId)
      if (testEnv) claimIn(dir, jobId)
      dropEarlier(jobId, id, at)
    },
    drop,
  }
}

export function setTestEnv(owner: Owner, testEnv: TestEnv, at = here()): { id: string; hasSlot: boolean } {
  const keys = new Set([owner.jobId, owner.id])
  const ownedIn = (root: string) => idsIn(root).find(id => keys.has(claimOf(join(root, id))))
  const slot = ownedIn(at.slots)
  const id = slot ?? ownedIn(at.runs) ?? freshId()
  const dir = join(at.runs, id)
  fill(dir, testEnv)
  claimIn(dir, owner.jobId ?? owner.id)
  if (slot) pointAt(join(at.slots, slot), dir)
  return { id, hasSlot: slot !== undefined }
}

export function readTestEnv(dir: string): TestEnv | null {
  const v = readJsonFile(join(dir, 'values.json'), log, 'test environment unreadable')
  if (!isRecord(v)) return null
  return { name: str(v.name), values: records(v.values).map(x => ({ name: str(x.name), value: str(x.value), isSecret: x.isSecret === true })) }
}

export function mendSlots(at = here()): void {
  for (const id of idsIn(at.slots)) {
    const secrets = join(at.slots, id, SECRETS)
    try {
      if (!existsSync(secrets)) writeAtomic(secrets, '', 0o600)
    } catch (err) {
      log.warn('test environment slot not mended', { id, err: errorMessage(err) })
    }
  }
}

export function testRunSweeper(at = here(), now: () => number = Date.now): (agents: readonly Owner[]) => number {
  const misses = new Map<string, number>()
  const age = (dir: string) => now() - statSync(dir).mtimeMs
  function sweep(root: string, isOver: (dir: string, jobId: string) => boolean): number {
    let removed = 0
    for (const id of idsIn(root)) {
      const dir = join(root, id)
      try {
        const jobId = claimOf(dir)
        const n = isOver(dir, jobId) ? (misses.get(dir) ?? 0) + 1 : 0
        misses.set(dir, n)
        if (n < MISSES) continue
        rmSync(dir, { recursive: true, force: true })
        misses.delete(dir)
        removed++
        log.info('test environment removed', { id, job: jobId })
      } catch (err) {
        log.warn('test environment not removed', { id, err: errorMessage(err) })
      }
    }
    return removed
  }
  return agents => {
    const owners = new Set(agents.flatMap(a => [a.jobId, a.id]))
    const runs = sweep(at.runs, (dir, jobId) => (jobId ? !owners.has(jobId) : age(dir) > DAY))
    const slots = sweep(at.slots, (dir, jobId) => !owners.has(jobId) && age(dir) > SLOT_KEEP_MS)
    mendSlots(at)
    return runs + slots
  }
}
