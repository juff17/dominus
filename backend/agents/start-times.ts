import { readFileSync } from 'node:fs'
import { maybeNum, rec } from '../core/json.ts'
import { type Logger, warnOnce } from '../core/log.ts'
import { TICKS_PER_S } from '../core/procfs.ts'
import { readStateFile, writeStateFile } from '../core/state-file.ts'
import { SET_BACK_MS, isAhead } from '../core/steady.ts'
import type { Session } from './sessions.ts'

const MOST_KEPT = 200
const TOO_EARLY_MS = 60_000

export const readUptime = (): string => readFileSync('/proc/uptime', 'utf8')

type StartWorld = { file: string; now: () => number; uptime: () => string; log: Logger; readOnly: boolean }

const parse = (v: unknown): Map<string, number> => new Map(Object.entries(rec(rec(v).starts)).flatMap(([key, at]) => (maybeNum(at) === undefined ? [] : [[key, Number(at)] as const])))

export function startTimes({ file, now, uptime, log, readOnly }: StartWorld): (sessions: readonly Session[]) => Session[] {
  let bootedAt = 0
  let starts: Map<string, number> | null = null

  function keep(key: string, start: number, known: Map<string, number>): void {
    known.delete(key)
    known.set(key, start)
    for (const old of [...known.keys()].slice(0, -MOST_KEPT)) known.delete(old)
    if (readOnly) return
    try {
      writeStateFile(file, { starts: Object.fromEntries(known) })
    } catch (err) {
      warnOnce(log, 'session starts not written', err, { path: file })
    }
  }

  return sessions => {
    const at = now()
    const known = (starts ??= readStateFile({ file, parse, log, unreadable: 'session starts unreadable' }))
    const booted = Math.round(at - Number.parseFloat(uptime()) * 1000)
    if (Math.abs(booted - bootedAt) > SET_BACK_MS) bootedAt = booted
    return sessions.map(s => {
      if (!s.procStart || !s.startedAt) return s
      const processStartedAt = Math.round(bootedAt + (Number(s.procStart) / TICKS_PER_S) * 1000)
      const key = `${s.pid}:${s.procStart}:${s.startedAt}`
      let startedAt = known.get(key) ?? s.startedAt
      if (isAhead(startedAt, at)) {
        log.info('session start put right', { id: s.sessionId, pid: s.pid, was: startedAt, now: processStartedAt })
        startedAt = processStartedAt
        keep(key, startedAt, known)
      }
      const isEarly = startedAt < processStartedAt - TOO_EARLY_MS
      return startedAt === s.startedAt && !isEarly ? s : { ...s, startedAt, ...(isEarly ? { processStartedAt } : {}) }
    })
  }
}
