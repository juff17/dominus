import { randomBytes } from 'node:crypto'
import { basename, join } from 'node:path'

import { isRecord, num, records, str } from '../../core/json.ts'
import { errorMessage, logger, warnOnce } from '../../core/log.ts'
import { stateFolder } from '../../core/state-file.ts'
import type { Link } from './board.ts'
import { NOTE_MOST } from './words.ts'

const log = logger('drafts')

export const DraftState = { Writing: 'writing', Ready: 'ready', Revising: 'revising', Filing: 'filing', Refused: 'refused', Filed: 'filed' } as const
export type DraftState = (typeof DraftState)[keyof typeof DraftState]
const DRAFT_STATES: readonly DraftState[] = Object.values(DraftState)

const VersionBy = { Agent: 'agent', You: 'you' } as const
type VersionBy = (typeof VersionBy)[keyof typeof VersionBy]
export type Version = { n: number; by: VersionBy; at: number; title: string; body: string; why?: string; isMinor?: true; from?: number }

export type DraftNote = { id: string; at: number; text: string; quote?: string; replyTo?: string; answered?: { at: number; version: number; reply: string } }

export type DraftFields = { type?: string; priority?: string; components?: string[]; labels?: string[]; sprint?: string; custom?: Record<string, string> }

export type WriterLink = Link & { session?: string; cwd?: string; isSession?: true }

export type Filed = { key: string; url: string; at: number; attached: number; type?: string; sprint?: string; warnings?: string[] }

export const RefusedBy = { Tracker: 'tracker', Dominus: 'dominus', Stopped: 'stopped', Unsure: 'unsure' } as const
export type RefusedBy = (typeof RefusedBy)[keyof typeof RefusedBy]
const refusedByOf = (v: unknown): RefusedBy | undefined => Object.values(RefusedBy).find(x => x === v)

export type Draft = {
  id: string
  provider: string
  board: { id: string; name: string; project: string }
  ask: string
  repo: string
  skill: string
  images: string[]
  state: DraftState
  createdAt: number
  updatedAt: number
  versions: Version[]
  fields: DraftFields
  notes: DraftNote[]
  writer: WriterLink | null
  writers: number
  earlier: Link[]
  closing: Link[]
  refused?: { at: number; err: string; by?: RefusedBy; fields?: string[] }
  filed?: Filed
  seenVersion?: number
  head?: number
  picked?: string[]
  site?: string
}

const TITLE_MOST = 255
const BODY_MOST = 32_000
const ASK_MOST = 4000
const LABEL = /^[^\s,]{1,255}$/

const draftId = (): string => `d${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
export const DRAFT_ID = /^d[a-z0-9]{6,24}$/

type Headed = Pick<Draft, 'versions' | 'head'>

export const current = (d: Headed): Version | null => d.versions.find(v => v.n === d.head) ?? d.versions.at(-1) ?? null
const newest = (d: Pick<Draft, 'versions'>): number => d.versions.at(-1)?.n ?? 0

const withHead = (d: Draft, n: number): Draft => {
  const { head: _, ...rest } = d
  return n === newest(d) ? rest : { ...rest, head: n }
}

export function labelsOf(versions: readonly Pick<Version, 'n' | 'isMinor' | 'from'>[]): string[] {
  const majorOf = new Map<number, number>()
  const minors: number[] = []
  return versions.map((v, i) => {
    const under = v.isMinor ? majorOf.get(v.from ?? versions[i - 1]?.n) : undefined
    const major = under ?? minors.push(0)
    majorOf.set(v.n, major)
    return under ? `${major}.${++minors[major - 1]}` : `${major}`
  })
}
const labelAt = (d: Pick<Draft, 'versions'>, n: number): string => labelsOf(d.versions)[d.versions.findIndex(v => v.n === n)] ?? ''
export const currentLabel = (d: Headed): string => labelAt(d, current(d)?.n ?? 0)
const majorAt = (d: Pick<Draft, 'versions'>, n: number): string => labelAt(d, n).split('.')[0]
export const openNotes = (d: Pick<Draft, 'notes'>): DraftNote[] => d.notes.filter(n => !n.answered)
export const isOpen = (d: Pick<Draft, 'state'>): boolean => d.state !== DraftState.Filed
export const isUnseen = (d: Pick<Draft, 'state' | 'versions' | 'head' | 'seenVersion'>): boolean => d.state === DraftState.Ready && (current(d)?.n ?? 0) > (d.seenVersion ?? 0) && current(d)?.by === VersionBy.Agent

export type NewDraft = { provider: string; board: Draft['board']; ask: string; repo: string; skill: string; images: string[]; sprint?: string; site?: string }

export function newDraft(o: NewDraft, now: number, id = draftId()): Draft {
  return {
    id,
    provider: o.provider,
    board: o.board,
    ask: o.ask.trim().slice(0, ASK_MOST),
    repo: o.repo,
    skill: o.skill,
    images: [...o.images],
    state: DraftState.Writing,
    createdAt: now,
    updatedAt: now,
    versions: [],
    fields: o.sprint ? { sprint: o.sprint } : {},
    notes: [],
    writer: null,
    writers: 0,
    earlier: [],
    closing: [],
    ...(o.site ? { site: o.site } : {}),
  }
}

export class DraftRefused extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const unrefused = (d: Draft): Draft => {
  const { refused, ...rest } = d
  return refused ? rest : d
}

export const MAY_EXIST: ReadonlySet<unknown> = new Set([RefusedBy.Stopped, RefusedBy.Unsure])
const mayExist = (d: Draft): d is Draft & { refused: NonNullable<Draft['refused']> } => MAY_EXIST.has(d.refused?.by)
const reworked = (d: Draft): Draft => (mayExist(d) ? d : unrefused(d))

const refuse = (code: string, message: string): never => {
  throw new DraftRefused(code, message)
}

function editable(d: Draft): void {
  if (d.state === DraftState.Filed) refuse('filed', `${d.id} is filed as ${d.filed?.key ?? 'a ticket'}: change it in the tracker`)
  if (d.state === DraftState.Filing) refuse('filing', 'This draft is being submitted')
}

const clean = (title: string, body: string): { title: string; body: string } => {
  const t = title.replace(/\s+/g, ' ').trim()
  if (!t) refuse('invalid', 'title is empty')
  if (t.length > TITLE_MOST) refuse('invalid', `title is over ${TITLE_MOST} characters`)
  if (body.length > BODY_MOST) refuse('invalid', `body is over ${BODY_MOST} characters`)
  return { title: t, body: body.replace(/\r\n/g, '\n').trim() }
}

function cleanFields(f: DraftFields): DraftFields {
  const out: DraftFields = {}
  if (f.type) out.type = f.type
  if (f.priority) out.priority = f.priority
  if (f.components?.length) out.components = [...new Set(f.components.filter(Boolean))]
  if (f.labels?.length) {
    const bad = f.labels.find(l => !LABEL.test(l))
    if (bad !== undefined) refuse('invalid', `label "${bad}" has a space or comma`)
    out.labels = [...new Set(f.labels)]
  }
  if (f.sprint) out.sprint = f.sprint
  const custom = Object.entries(f.custom ?? {}).filter(([, v]) => v)
  if (custom.length) out.custom = Object.fromEntries(custom)
  return out
}

const mergeFields = (was: DraftFields, next: DraftFields): DraftFields => ({ ...was, ...next, ...(next.custom ? { custom: { ...was.custom, ...next.custom } } : {}) })

const valuesOf = ({ custom, ...own }: DraftFields): Record<string, unknown> => ({ ...own, ...custom })

export function readByWriter(d: Draft): Draft {
  const { picked, ...rest } = d
  return picked ? rest : d
}

function keepPicked(d: Draft, next: DraftFields): void {
  const [was, now] = [valuesOf(d.fields), valuesOf(next)]
  const undone = (d.picked ?? []).filter(id => id in now && JSON.stringify(now[id]) !== JSON.stringify(was[id]))
  if (undone.length) refuse('stale', `the user changed ${undone.join(', ')} on ${d.id} since you read it: read it again with get_ticket_draft, keep the user’s changes, and save on top`)
}

export type AgentSave = { title: string; body: string; fields?: DraftFields; version: number; answering?: string[]; reply?: string; why?: string }

export function saveByAgent(d: Draft, s: AgentSave, now: number): Draft {
  editable(d)
  const at = current(d)?.n ?? 0
  if (s.version !== at) refuse('stale', `${d.id} is at v${at}, not v${s.version}: read it again with get_ticket_draft, keep the user’s changes, and save on top`)
  const sent = s.fields && cleanFields(s.fields)
  if (sent) keepPicked(d, sent)
  const { title, body } = clean(s.title, s.body)
  const answering = new Set(s.answering ?? [])
  for (const id of answering) if (!d.notes.some(n => n.id === id && !n.answered)) refuse('invalid', `no open note ${id} on ${d.id}`)
  const was = current(d)
  const isSame = answering.size > 0 && title === was?.title && body === was.body
  const isMinor = !!was && answering.size > 0 && d.notes.every(x => !answering.has(x.id) || x.replyTo)
  const last = newest(d)
  const n = isSame ? at : last + 1
  const notes = d.notes.map(x => (answering.has(x.id) ? { ...x, answered: { at: now, version: n, reply: (s.reply ?? '').trim().slice(0, NOTE_MOST) } } : x))
  const left = notes.some(x => !x.answered)
  const read = readByWriter(reworked(d))
  return {
    ...(isSame ? read : withHead(read, last)),
    state: left ? DraftState.Revising : DraftState.Ready,
    updatedAt: now,
    versions: isSame ? d.versions : [...d.versions, { n, by: VersionBy.Agent, at: now, title, body, ...(s.why ? { why: s.why.trim().slice(0, 1000) } : {}), ...(isMinor ? { isMinor } : {}), ...(at === last ? {} : { from: at }) }],
    fields: sent ? mergeFields(d.fields, sent) : d.fields,
    notes,
  }
}

export type UserEdit = { title?: string; body?: string; fields?: DraftFields; version: number }

function withoutFixed(d: Draft, changed: readonly string[]): Draft {
  if (changed.includes('type')) return reworked(d)
  const left = d.refused?.fields?.filter(id => !changed.includes(id)) ?? []
  return left.length && d.refused && !mayExist(d) ? { ...d, refused: { ...d.refused, fields: left } } : reworked(d)
}

export function editByUser(d: Draft, e: UserEdit, now: number): Draft {
  editable(d)
  const was = current(d)
  if (!was) refuse('writing', `${d.id} has no draft yet: wait for the agent’s first version`)
  const at = was?.n ?? 0
  if (e.version !== at) refuse('stale', `the draft changed to v${currentLabel(d)} while you edited it`)
  const fields = e.fields ? cleanFields(mergeFields(d.fields, e.fields)) : d.fields
  const texts = e.title !== undefined || e.body !== undefined
  const changed = Object.keys(valuesOf(e.fields ?? {}))
  const picked = [...new Set([...(d.picked ?? []), ...changed])]
  const mine: Draft = { ...d, fields, updatedAt: now, ...(picked.length ? { picked } : {}) }
  const reopened = openNotes(d).length ? DraftState.Revising : DraftState.Ready
  const settled = (next: Draft): Draft => ({ ...next, state: d.state !== DraftState.Refused ? d.state : next.refused && !mayExist(next) ? DraftState.Refused : reopened })
  if (!texts) return settled(withoutFixed(mine, changed))
  const { title, body } = clean(e.title ?? was?.title ?? '', e.body ?? was?.body ?? '')
  if (title === was?.title && body === was?.body) return mine
  const last = newest(d)
  return {
    ...withHead(settled(reworked(mine)), last),
    versions: [...d.versions, { n: last + 1, by: VersionBy.You, at: now, title, body, ...(at === last ? {} : { from: at }) }],
    seenVersion: last + 1,
  }
}

const VERSION_THREAD = /^v([1-9]\d{0,5})$/

function threadOf(d: Draft, replyTo: string): string {
  const n = Number(VERSION_THREAD.exec(replyTo)?.[1] ?? 0)
  const isVersion = d.versions.some(v => v.n === n && v.by === VersionBy.Agent)
  const note = d.notes.find(x => x.id === replyTo)
  if (!isVersion && !note) refuse('invalid', `no note ${replyTo} on ${d.id} to reply to`)
  const id = note?.replyTo ?? replyTo
  const says = d.notes.filter(x => x.id === id || x.replyTo === id)
  if (says.some(x => !x.answered)) return id
  const root = Number(VERSION_THREAD.exec(id)?.[1] ?? 0)
  const majors = [...(root ? [root] : []), ...says.map(x => x.answered?.version ?? 0)].map(v => majorAt(d, v))
  if (!majors.includes(majorAt(d, current(d)?.n ?? 0))) refuse('invalid', `that thread is on v${majors.at(-1)}: open v${majors.at(-1)} to reply to it`)
  return id
}

function goTo(d: Draft, version: number): Draft {
  if (version === current(d)?.n) return d
  if (!d.versions.some(v => v.n === version)) refuse('invalid', `no version ${version} of ${d.id}`)
  if (openNotes(d).length) refuse('revising', `the agent is still answering your note on v${currentLabel(d)}`)
  return withHead(d, version)
}

export type NewNote = { text: string; quote?: string; replyTo?: string; version?: number }

export function addNote(was: Draft, { text, quote, replyTo, version }: NewNote, now: number): { draft: Draft; note: DraftNote } {
  editable(was)
  const d = version === undefined ? was : goTo(was, version)
  const t = text.trim()
  if (!t) refuse('invalid', 'the note is empty')
  if (t.length > NOTE_MOST) refuse('invalid', `the note is over ${NOTE_MOST} characters`)
  const note: DraftNote = { id: `n${now.toString(36)}${randomBytes(2).toString('hex')}`, at: now, text: t, ...(quote?.trim() ? { quote: quote.trim().slice(0, 1000) } : {}), ...(replyTo ? { replyTo: threadOf(d, replyTo) } : {}) }
  return { draft: { ...reworked(d), notes: [...d.notes, note], state: d.versions.length ? DraftState.Revising : d.state, updatedAt: now }, note }
}

export function startFiling(d: Draft, version: number, now: number): Draft {
  editable(d)
  const v = current(d)
  if (!v) refuse('writing', `${d.id} has no draft yet`)
  if (v?.n !== version) refuse('stale', `the draft changed to v${currentLabel(d)} since you looked`)
  return { ...d, state: DraftState.Filing, updatedAt: now }
}

export const writersOf = (d: Draft): Link[] => [...d.earlier, ...(d.writer && !d.writer.isSession ? [d.writer] : [])]

export const filedOk = (d: Draft, f: Filed, closes = false): Draft => ({ ...unrefused(d), state: DraftState.Filed, filed: f, updatedAt: f.at, closing: closes ? writersOf(d) : [] })

export const filedRefused = (d: Draft, by: RefusedBy, err: string, now: number, fields: string[] = []): Draft => ({ ...d, state: DraftState.Refused, refused: { at: now, err: err.slice(0, 2000), by: mayExist(d) ? d.refused.by : by, ...(fields.length ? { fields } : {}) }, updatedAt: now })

export function withWriter(d: Draft, w: WriterLink): Draft {
  return { ...d, writer: w, writers: d.writers + 1, earlier: writersOf(d).filter(l => !w.jobId || l.jobId !== w.jobId), ...(isOpen(d) ? {} : { closing: [...d.closing, w] }) }
}

export const seen = (d: Draft): Draft => ({ ...d, seenVersion: current(d)?.n ?? 0 })

const versionOf = (v: unknown): Version | null => {
  if (!isRecord(v) || !Number.isSafeInteger(v.n) || (v.by !== 'agent' && v.by !== 'you') || typeof v.title !== 'string' || typeof v.body !== 'string') return null
  return { n: v.n as number, by: v.by, at: num(v.at), title: v.title, body: v.body, ...(typeof v.why === 'string' ? { why: v.why } : {}), ...(v.isMinor === true ? { isMinor: true } : {}), ...(Number.isSafeInteger(v.from) ? { from: v.from as number } : {}) }
}

const noteOf = (v: unknown): DraftNote | null => {
  if (!isRecord(v) || typeof v.id !== 'string' || typeof v.text !== 'string') return null
  const a = isRecord(v.answered) ? { at: num(v.answered.at), version: num(v.answered.version), reply: str(v.answered.reply) } : undefined
  return { id: v.id, at: num(v.at), text: v.text, ...(typeof v.quote === 'string' ? { quote: v.quote } : {}), ...(typeof v.replyTo === 'string' ? { replyTo: v.replyTo } : {}), ...(a ? { answered: a } : {}) }
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

const linkOf = (v: unknown): Link | null => (isRecord(v) && typeof v.name === 'string' ? { name: v.name, at: num(v.at), ...(typeof v.jobId === 'string' ? { jobId: v.jobId } : {}) } : null)

const writerLinkOf = (v: unknown): WriterLink | null => {
  const link = linkOf(v)
  if (!link || !isRecord(v)) return null
  return { ...link, ...(str(v.session) ? { session: str(v.session) } : {}), ...(str(v.cwd) ? { cwd: str(v.cwd) } : {}), ...(v.isSession === true ? { isSession: true } : {}) }
}

const linksOf = (v: unknown): Link[] => records(v).map(linkOf).filter((x): x is Link => !!x)

export function draftOf(v: unknown): Draft | null {
  if (!isRecord(v) || typeof v.id !== 'string' || !DRAFT_ID.test(v.id) || !(DRAFT_STATES as readonly string[]).includes(str(v.state))) return null
  const b = isRecord(v.board) ? v.board : {}
  const f = isRecord(v.fields) ? v.fields : {}
  const filed = isRecord(v.filed) && typeof v.filed.key === 'string' ? { key: v.filed.key, url: str(v.filed.url), at: num(v.filed.at), attached: num(v.filed.attached), ...(str(v.filed.type) ? { type: str(v.filed.type) } : {}), ...(str(v.filed.sprint) ? { sprint: str(v.filed.sprint) } : {}), ...(strs(v.filed.warnings).length ? { warnings: strs(v.filed.warnings) } : {}) } : undefined
  const by = isRecord(v.refused) ? refusedByOf(v.refused.by) : undefined
  const refused = isRecord(v.refused) ? { at: num(v.refused.at), err: str(v.refused.err), ...(by ? { by } : {}), ...(strs(v.refused.fields).length ? { fields: strs(v.refused.fields) } : {}) } : undefined
  return {
    id: v.id,
    provider: str(v.provider) || 'jira',
    board: { id: str(b.id), name: str(b.name), project: str(b.project) },
    ask: str(v.ask),
    repo: str(v.repo),
    skill: str(v.skill),
    images: strs(v.images),
    state: v.state as DraftState,
    createdAt: num(v.createdAt),
    updatedAt: num(v.updatedAt),
    versions: (Array.isArray(v.versions) ? v.versions : []).map(versionOf).filter((x): x is Version => !!x),
    fields: {
      ...(str(f.type) ? { type: str(f.type) } : {}),
      ...(str(f.priority) ? { priority: str(f.priority) } : {}),
      ...(strs(f.components).length ? { components: strs(f.components) } : {}),
      ...(strs(f.labels).length ? { labels: strs(f.labels) } : {}),
      ...(str(f.sprint) ? { sprint: str(f.sprint) } : {}),
      ...(isRecord(f.custom) ? { custom: Object.fromEntries(Object.entries(f.custom).filter((x): x is [string, string] => typeof x[1] === 'string')) } : {}),
    },
    notes: records(v.notes).map(noteOf).filter((x): x is DraftNote => !!x),
    writer: writerLinkOf(v.writer),
    writers: num(v.writers),
    earlier: linksOf(v.earlier),
    closing: linksOf(v.closing),
    ...(refused ? { refused } : {}),
    ...(filed ? { filed } : {}),
    ...(typeof v.seenVersion === 'number' ? { seenVersion: v.seenVersion } : {}),
    ...(Number.isSafeInteger(v.head) ? { head: v.head as number } : {}),
    ...(strs(v.picked).length ? { picked: strs(v.picked) } : {}),
    ...(str(v.site) ? { site: str(v.site) } : {}),
  }
}

export type DraftStore = { all: () => Draft[]; get: (id: string) => Draft | undefined; put: (d: Draft) => void; remove: (id: string) => void }

export function draftStore(dir: string): DraftStore {
  const drafts = new Map<string, Draft>()
  let seen: ReadonlyMap<string, string> = new Map()

  function load(f: string): void {
    const r = stateFolder(dir).read(f)
    if (!r.found && !r.missing) log.warn('draft unreadable', { path: join(dir, f), err: errorMessage(r.err) })
    const d = draftOf(r.found ? r.value : undefined)
    if (d && `${d.id}.json` === f) drafts.set(d.id, d.state === DraftState.Filing ? filedRefused(d, RefusedBy.Stopped, 'Check the tracker before you submit it again.', Date.now()) : d)
    else log.warn('draft skipped', { path: join(dir, f) })
  }

  function current(): Map<string, Draft> {
    let now = seen
    try {
      now = stateFolder(dir).versions()
    } catch (err) {
      warnOnce(log, 'drafts folder unreadable', err, { path: dir })
    }
    for (const f of seen.keys()) if (!now.has(f)) drafts.delete(basename(f, '.json'))
    for (const [f, version] of now) if (f.endsWith('.json') && seen.get(f) !== version) load(f)
    seen = now
    return drafts
  }

  current()
  return {
    all: () => [...current().values()],
    get: id => current().get(id),
    put(d) {
      current()
      stateFolder(dir).write(`${d.id}.json`, d)
      drafts.set(d.id, d)
      seen = stateFolder(dir).versions()
    },
    remove(id) {
      current()
      stateFolder(dir).remove(`${id}.json`)
      drafts.delete(id)
      seen = stateFolder(dir).versions()
    },
  }
}
