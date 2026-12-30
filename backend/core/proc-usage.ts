import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { errCode } from './log.ts'
import { isGone } from './procfs.ts'

export type Memory = { kb: number; swapKb: number }

const field = (text: string, name: string): number => Number(text.match(new RegExp(`^${name}:\\s+(\\d+) kB$`, 'm'))?.[1] ?? 0)

const isClosed = (err: unknown): boolean => errCode(err) === 'EACCES' || errCode(err) === 'EPERM'

export async function memoryOf(pid: number, dir = '/proc'): Promise<Memory | null> {
  const read = (name: string): Promise<string> => readFile(join(dir, String(pid), name), 'utf8')
  try {
    const shared = await read('smaps_rollup')
    return { kb: field(shared, 'Pss'), swapKb: field(shared, 'SwapPss') }
  } catch (err) {
    if (isGone(err)) return null
    if (!isClosed(err)) throw err
  }
  try {
    const own = await read('status')
    return { kb: field(own, 'RssAnon'), swapKb: field(own, 'VmSwap') }
  } catch (err) {
    if (isGone(err)) return null
    throw err
  }
}
