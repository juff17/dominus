import { join } from 'node:path'
import { num, records, str } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import type { LogLine } from '../../core/logline.ts'
import { type Collection, DAY, centerDir, collection, linesOf } from './store.ts'

export const ReportKind = { NeedsYou: 'needs_you', WorthKnowing: 'worth_knowing', AllFine: 'all_fine' } as const
type ReportKind = (typeof ReportKind)[keyof typeof ReportKind]
export const KINDS: readonly ReportKind[] = Object.values(ReportKind)
export const ReportState = { Open: 'open', Done: 'done', Replaced: 'replaced' } as const
export type ReportState = (typeof ReportState)[keyof typeof ReportState]
type ReportUpdate = { at: number; text: string }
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
  updates: ReportUpdate[]
  state: ReportState
  isSeen: boolean
  note: string
  isDismissed: boolean
  at: number
}
export const LIMITS = { title: 80, why: 400, next: 160, news: 200, lines: 10, services: 10, updates: 20 } as const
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
        updates: records(v.updates).flatMap(u => (str(u.text) ? [{ at: num(u.at), text: str(u.text) }] : [])),
        state: STATES.find(s => s === v.state) ?? ReportState.Open,
        isSeen: v.isSeen === true,
        note: str(v.note),
        isDismissed: v.isDismissed === true,
        at: num(v.at),
      }
    : null

export type NewReport = Pick<Report, 'watcherId' | 'watcher' | 'kind' | 'title' | 'why' | 'next' | 'services' | 'lines' | 'sameAs'>
export type ReportNews = { watcherId: string; news: string; kind?: ReportKind; title?: string; why?: string; next?: string; services: string[]; lines: LogLine[] }

export const changedAt = (r: Pick<Report, 'at' | 'updates'>): number => r.updates.at(-1)?.at ?? r.at

export class ReportError extends Error {
  readonly field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}

export type ReportBook = ReturnType<typeof reportBook>

export function reportBook(o: { now: () => number; log: Logger; dir?: string; note: (r: Report) => string; editNote: (id: string, r: Report) => boolean; dropNote: (id: string) => void }) {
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

  function tell(r: Report): Report {
    if (r.kind !== ReportKind.NeedsYou) {
      if (!r.note && !r.isDismissed) return r
      if (r.note) o.dropNote(r.note)
      const quiet = saved.put({ ...r, note: '', isDismissed: false })
      const root = rootOf(r.id)
      const other = saved.all().find(x => x.state === ReportState.Open && x.kind === ReportKind.NeedsYou && rootOf(x.id) === root)
      if (other && r.isDismissed) saved.put({ ...other, isDismissed: true })
      else if (other) tell(other)
      return quiet
    }
    if (r.isDismissed) return r
    if (r.note) return o.editNote(r.note, r) ? r : saved.put({ ...r, note: o.note(r) })
    const root = rootOf(r.id)
    const isTold = saved.all().some(x => x.state === ReportState.Open && (x.note !== '' || x.isDismissed) && rootOf(x.id) === root)
    return isTold ? r : saved.put({ ...r, note: o.note(r) })
  }

  function add(n: NewReport): Report {
    const same = n.sameAs ? saved.get(n.sameAs) : undefined
    if (n.sameAs && !same) throw new ReportError('sameAs', `There is no report ${n.sameAs}: list_reports names the open ones`)
    if (same && same.state !== ReportState.Open) throw new ReportError('sameAs', `${same.id} is no longer open: send this without sameAs`)
    if (same && same.watcherId === n.watcherId) throw new ReportError('sameAs', `${same.id} is your own report: use update_report if this has the same cause, or leave sameAs out if it is something else`)
    const made = saved.put({ ...n, id: `r${saved.next()}`, sameAs: same ? rootOf(same.id) : null, updates: [], state: ReportState.Open, isSeen: false, note: '', isDismissed: false, at: o.now() })
    const now = o.now()
    saved.keep(r => (r.state === ReportState.Open && r.kind === ReportKind.NeedsYou) || now - changedAt(r) < KEPT_MS)
    return tell(made)
  }

  function update(id: string, n: ReportNews): Report {
    const r = saved.get(id)
    if (!r) throw new ReportError('reportId', `There is no report ${id}: list_reports names the open ones`)
    if (r.watcherId !== n.watcherId) throw new ReportError('reportId', `${id} is another watcher’s: use report with sameAs`)
    if (r.state !== ReportState.Open) throw new ReportError('reportId', `${id} is closed: if it is happening again, send a new report`)
    const refs = new Set(r.lines.map(l => l.ref))
    return tell(
      saved.put({
        ...r,
        kind: n.kind ?? r.kind,
        title: n.title ?? r.title,
        why: n.why ?? r.why,
        next: n.next ?? r.next,
        services: [...new Set([...r.services, ...n.services])].slice(0, LIMITS.services),
        lines: [...r.lines, ...n.lines.filter(l => !refs.has(l.ref))].sort((a, b) => a.at - b.at).slice(-LIMITS.lines),
        updates: [...r.updates, { at: o.now(), text: n.news }].slice(-LIMITS.updates),
        isSeen: false,
      }),
    )
  }

  return {
    add,
    update,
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
    dismissed: (note: string): void => {
      const r = saved.all().find(x => x.note === note)
      if (r) saved.put({ ...r, note: '', isDismissed: true })
    },
    seen: (id: string): Report | undefined => {
      const r = saved.get(id)
      return r && (r.isSeen ? r : saved.put({ ...r, isSeen: true }))
    },
    version: () => saved.version(),
  }
}
