import { createHash } from 'node:crypto'

import { type Logger, errorMessage, logger } from '../core/log.ts'
import { tilde } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { type Brings, bringsOf, isTrusted, isUntrusted, trustFolder, trustRoot } from './trust.ts'

export type AgainResult = { isOk: boolean; message: string }
export type Again = () => Promise<AgainResult>
export type Refused = { key: string; title: string; cwd: string; isAuto: boolean; again: Again }
export type UntrustedRepo = { id: string; folder: string; brings: Brings[]; starts: { title: string; isAuto: boolean; at: number }[] }
export type HeldStart = { key: string; title: string; folder: string }
export type DismissedStart = { key: string; folder: string }

type Held = Refused & { root: string; at: number; isDismissed: boolean }

export type HoldsWorld = {
  now: () => number
  isTrusted: (dir: string) => boolean
  trust: (dir: string) => void
  log: Pick<Logger, 'info' | 'error'>
}

export type Holds = {
  hold: (r: Refused) => string
  waiting: (key: string) => string | null
  drop: (key: string) => void
  list: () => UntrustedRepo[]
  trust: (id: string) => Promise<AgainResult | null>
  trustFolder: (dir: string) => void
  startRest: (dir: string) => Promise<AgainResult | null>
  dismiss: (id: string) => boolean
  starts: () => HeldStart[]
  dismissed: () => DismissedStart[]
  restore: (starts: readonly HeldStart[], dismissed?: readonly DismissedStart[]) => void
  giveUp: () => HeldStart[]
  onChange: (f: () => void) => void
}

const MOST_DISMISSED = 200

const idOf = (root: string): string => createHash('sha1').update(root).digest('hex').slice(0, 12)

export function createHolds(w: HoldsWorld): Holds {
  const held = new Map<string, Held>()
  const lost = new Map<string, HeldStart>()
  const dismissed = new Map<string, string>()
  const brings = new Map<string, Brings[]>()
  const watchers: (() => void)[] = []
  const changed = (): void => {
    for (const f of watchers) f()
  }
  const shown = (): Held[] => [...held.values()].filter(h => !h.isDismissed)
  const said = (h: Pick<Held, 'root' | 'title'>): string => t('agents.trust.held', { folder: tilde(h.root), title: h.title })

  function keepDismissed(key: string, folder: string): void {
    dismissed.delete(key)
    dismissed.set(key, folder)
    const [oldest] = dismissed.keys()
    if (dismissed.size > MOST_DISMISSED && oldest !== undefined) dismissed.delete(oldest)
  }

  function forget(root: string): Held[] {
    const gone = [...held.values()].filter(h => h.root === root)
    for (const h of gone) held.delete(h.key)
    const quiet = [...dismissed].filter(([, folder]) => folder === root)
    for (const [key] of quiet) dismissed.delete(key)
    brings.delete(root)
    if (gone.length || quiet.length) changed()
    return gone.filter(h => !h.isDismissed)
  }

  async function startAll(root: string): Promise<AgainResult | null> {
    const results: AgainResult[] = []
    for (const h of forget(root)) {
      const r = await h.again().catch((err: unknown): AgainResult => ({ isOk: false, message: errorMessage(err) }))
      w.log.info('held start ran', { id: h.key, path: root, ok: r.isOk, ...(r.isOk ? {} : { err: r.message }) })
      results.push({ isOk: r.isOk, message: r.message })
    }
    if (results.length < 2) return results[0] ?? null
    const failed = results.filter(r => !r.isOk)
    if (failed.length) return { isOk: false, message: failed.map(r => r.message).join('; ') }
    return { isOk: true, message: t('agents.trust.started', { n: results.length, folder: tilde(root) }) }
  }

  return {
    hold: r => {
      const had = held.get(r.key)
      const root = trustRoot(r.cwd)
      if (!r.isAuto) dismissed.delete(r.key)
      held.set(r.key, { ...r, root, at: had?.at ?? w.now(), isDismissed: dismissed.has(r.key) })
      brings.set(root, bringsOf(root))
      lost.delete(r.key)
      changed()
      return said({ root, title: r.title })
    },
    waiting: key => {
      const h = held.get(key)
      return h && !w.isTrusted(h.cwd) ? said(h) : null
    },
    drop: key => {
      const wasKept = [lost.delete(key), dismissed.delete(key), held.delete(key)]
      if (wasKept.includes(true)) changed()
    },
    list: () => {
      const byRoot = Map.groupBy(
        shown().sort((a, b) => a.at - b.at),
        h => h.root,
      )
      return [...byRoot].map(([root, starts]) => ({ id: idOf(root), folder: root, brings: brings.get(root) ?? [], starts: starts.map(({ title, isAuto, at }) => ({ title, isAuto, at })) }))
    },
    trust: async id => {
      const root = shown().find(h => idOf(h.root) === id)?.root
      if (!root) return null
      w.trust(root)
      return startAll(root)
    },
    trustFolder: dir => w.trust(dir),
    startRest: dir => startAll(trustRoot(dir)),
    dismiss: id => {
      const mine = shown().filter(h => idOf(h.root) === id)
      for (const h of mine) {
        if (h.isAuto) {
          h.isDismissed = true
          keepDismissed(h.key, h.root)
        } else held.delete(h.key)
      }
      if (mine.length) changed()
      return mine.length > 0
    },
    starts: () => [...lost.values(), ...shown().map(h => ({ key: h.key, title: h.title, folder: h.root }))],
    dismissed: () => [...dismissed].map(([key, folder]) => ({ key, folder })),
    restore: (starts, quiet = []) => {
      for (const s of starts) if (!held.has(s.key)) lost.set(s.key, s)
      for (const d of quiet) if (!w.isTrusted(d.folder)) keepDismissed(d.key, d.folder)
    },
    giveUp: () => {
      const gone = [...lost.values()]
      lost.clear()
      return gone
    },
    onChange: f => void watchers.push(f),
  }
}

export const heldStarts = createHolds({ now: Date.now, isTrusted: dir => isTrusted(dir), trust: dir => trustFolder(dir), log: logger('trust') })

export function holdRestart(a: { title: string; cwd: string; jobId: string | null }, err: string, isAuto: boolean, again: Again, on: Holds = heldStarts): string | null {
  if (!isUntrusted(err)) return null
  return on.hold({ key: `restart\n${a.jobId}`, title: a.title, cwd: a.cwd, isAuto, again })
}
