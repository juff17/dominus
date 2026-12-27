import type { ForgeId } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import type { Stored } from '../proposals/types.ts'
import type { HostResult } from './forge.ts'
import { parsePrUrl, prIndex, sameUrl } from './rows.ts'

const WAITS_MS = [2000, 3000, 5000, 10_000, 15_000]

export function openedPr(p: Stored): { forge: ForgeId; url: string } | null {
  if (p.kind !== 'open' || p.status !== 'done') return null
  const url = str(rec(p.result).url)
  const pr = parsePrUrl(url)
  return pr && { forge: pr.forge, url }
}

type OpenedWorld = {
  hosts: () => readonly HostResult[]
  isPaused: (h: HostResult) => boolean
  read: (forge: ForgeId) => Promise<void>
  sleep: (ms: number) => Promise<void>
  now: () => number
  log: Pick<Logger, 'info' | 'warn'>
}

export async function readOpened(w: OpenedWorld, forge: ForgeId, url: string): Promise<void> {
  const host = parsePrUrl(url)?.host
  const isListed = (): boolean => prIndex(w.hosts()).has(sameUrl(url))
  const canRead = (): boolean => w.hosts().some(h => h.forge === forge && h.host === host && !w.isPaused(h))
  const started = w.now()
  let reads = 1
  await w.read(forge)
  for (const wait of WAITS_MS) {
    if (isListed() || !canRead()) break
    await w.sleep(wait)
    await w.read(forge)
    reads++
  }
  const fields = { id: url, reads, ms: w.now() - started }
  if (isListed()) w.log.info('opened pr listed', fields)
  else if (!canRead()) w.log.info('opened pr not looked for, host not read', fields)
  else w.log.warn('opened pr not listed yet', fields)
}
