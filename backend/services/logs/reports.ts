import { join } from 'node:path'
import { num, str } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import type { LogLine } from '../../core/logline.ts'
import { type Collection, DAY, centerDir, collection, linesOf } from './store.ts'

export const ReportKind = { NeedsYou: 'needs_you', WorthKnowing: 'worth_knowing', AllFine: 'all_fine' } as const
type ReportKind = (typeof ReportKind)[keyof typeof ReportKind]
export const KINDS: readonly ReportKind[] = Object.values(ReportKind)
export const ReportState = { Open: 'open', Done: 'done', Replaced: 'replaced' } as const
export type ReportState = (typeof ReportState)[keyof typeof ReportState]
export type Report = {
  id: string
  watcherId: string
  watcher: string
  kind: ReportKind
  title: string
  why: string
  next: string
  services: string[]
  lines: LogLine[]
  sameAs: string | null
  replaces: string | null
  state: ReportState
  isSeen: boolean
  note: string
  at: number
}
export const LIMITS = { title: 80, why: 400, next: 160, lines: 10, services: 10 } as const
const KEPT_MS = 30 * DAY
const STATES: readonly ReportState[] = [ReportState.Open, ReportState.Done, ReportState.Replaced]

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const reportOf = (v: Record<string, unknown>): Report | null =>
  /^r\d+$/.test(str(v.id))
    ? {
        id: str(v.id),
        watcherId: str(v.watcherId),
        watcher: str(v.watcher),
        kind: KINDS.find(k => k === v.kind) ?? ReportKind.WorthKnowing,
        title: str(v.title),
        why: str(v.why),
        next: str(v.next),
        services: strings(v.services),
        lines: linesOf(v.lines),
        sameAs: str(v.sameAs) || null,
        replaces: str(v.replaces) || null,
        state: STATES.find(s => s === v.state) ?? ReportState.Open,
        isSeen: v.isSeen === true,
        note: str(v.note),
        at: num(v.at),
      }
    : null

export type NewReport = Pick<Report, 'watcherId' | 'watcher' | 'kind' | 'title' | 'why' | 'next' | 'services' | 'lines' | 'sameAs' | 'replaces'>

export class ReportError extends Error {
  readonly field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}

export type ReportBook = ReturnType<typeof reportBook>

export function reportBook(o: { now: () => number; log: Logger; dir?: string; note: (r: Report) => string; dropNote: (id: string) => void }) {
  const saved: Collection<Report> = collection(join(o.dir ?? centerDir(), 'reports.json'), reportOf, o.log)
  const close = (r: Report, state: ReportState): Report => {
    if (r.note) o.dropNote(r.note)
    return saved.put({ ...r, state, isSeen: true, note: '' })
  }

  function rootOf(id: string): string {
    const been = new Set<string>()
    let at = id
    for (;;) {
      const up = saved.get(at)?.sameAs
      if (!up || been.has(up) || !saved.get(up)) return at
      been.add(at)
      at = up
    }
  }

  function add(n: NewReport): Report {
    const same = n.sameAs ? saved.get(n.sameAs) : undefined
    if (n.sameAs && !same) throw new ReportError('sameAs', `There is no report ${n.sameAs}: list_reports names the open ones`)
    if (same && same.state !== ReportState.Open) throw new ReportError('sameAs', `${same.id} is no longer open: send this without sameAs`)
    const old = n.replaces ? saved.get(n.replaces) : undefined
    if (n.replaces && (!old || old.watcherId !== n.watcherId)) throw new ReportError('replaces', 'replaces names one of your own reports')
    const kept = old?.sameAs ? saved.get(rootOf(old.sameAs)) : undefined
    const made = saved.put({ ...n, id: `r${saved.next()}`, sameAs: same ? rootOf(same.id) : kept?.state === ReportState.Open ? kept.id : null, state: ReportState.Open, isSeen: false, note: '', at: o.now() })
    if (old && old.state === ReportState.Open) {
      for (const r of saved.all()) if (r.state === ReportState.Open && r.sameAs === old.id && r.id !== made.id) saved.put({ ...r, sameAs: made.id })
      close(old, ReportState.Replaced)
    }
    const now = o.now()
    saved.keep(r => (r.state === ReportState.Open && r.kind === ReportKind.NeedsYou) || now - r.at < KEPT_MS)
    if (made.kind !== ReportKind.NeedsYou) return made
    const root = rootOf(made.id)
    const isTold = saved.all().some(r => r.state === ReportState.Open && r.note !== '' && rootOf(r.id) === root)
    return isTold ? made : saved.put({ ...made, note: o.note(made) })
  }

  return {
    add,
    get: (id: string) => saved.get(id),
    all: () => saved.all(),
    open: () => saved.all().filter(r => r.state === ReportState.Open),
    of: (watcherId: string) => saved.all().filter(r => r.watcherId === watcherId),
    done: (id: string): Report | undefined => {
      const r = saved.get(id)
      if (!r) return undefined
      const root = rootOf(id)
      for (const x of saved.all().filter(x => x.state === ReportState.Open && x.id !== id && rootOf(x.id) === root)) close(x, ReportState.Done)
      return close(r, ReportState.Done)
    },
    seen: (id: string): Report | undefined => {
      const r = saved.get(id)
      return r && (r.isSeen ? r : saved.put({ ...r, isSeen: true }))
    },
    version: () => saved.version(),
  }
}
