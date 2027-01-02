import { isAbsolute } from 'node:path'

import { type Agent, AgentState } from '../../agents/classify.ts'
import type { Again } from '../../agents/holds.ts'
import { type DraftSpec, slug } from '../../agents/launch.ts'
import { isDir } from '../../core/repos.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { tilde } from '../../core/paths.ts'
import { brief } from '../../core/plain.ts'
import { draftNote } from '../../core/prompts/ticket.ts'
import { isAfter, isJustNow, steadyClock } from '../../core/steady.ts'
import { t } from '../../core/text.ts'
import { row } from '../../settings/catalog.ts'
import { App, find } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { Nudged } from '../../agents/nudge.ts'
import { isIdOf } from '../../agents/owner.ts'
import { isLinked } from './board.ts'
import {
  type AgentSave,
  type Draft,
  type DraftFields,
  DraftRefused,
  type DraftStore,
  RefusedBy,
  type NewNote,
  type UserEdit,
  type WriterLink,
  addNote,
  current,
  currentLabel,
  editByUser,
  filedOk,
  filedRefused,
  isOpen,
  isUnseen,
  labelsOf,
  newDraft,
  openNotes,
  readByWriter,
  saveByAgent,
  seen,
  startFiling,
  withWriter, DraftState,
} from './drafts.ts'
import { fieldValue, refusedFields } from '../../clients/jira/field-values.ts'
import { missingRequired } from '../../clients/jira/jira-writer.ts'
import { optionFor } from '../../clients/jira/options.ts'
import { type FieldSpec, type IssueType, type NewTicket, type Result, type Sprint, SprintState, type TicketFields, type TicketWriter, Why } from '../../clients/jira/tracker.ts'
import { FieldKind } from '../../clients/jira/field-kind.ts'

const log = logger('drafts')

export const STARTING_MS = 45_000
const BUSY_MS = 10_000
const FILED_KEPT = 50

type DraftBoard = { id: string; name: string; sprint: Sprint | null }

export type DraftWorld = {
  store: DraftStore
  now: () => number
  agents: () => Agent[] | null
  start: (spec: DraftSpec, again: Again, title: string) => Promise<{ err: string; name: string; jobId: string }>
  stop: (jobId: string) => Promise<{ ok: boolean; err: string }>
  tell: (a: Agent, prompt: string) => Promise<Nudged>
  hasSession: (session: string, cwd: string) => boolean
  writer: (board?: string) => TicketWriter | null
  board: () => DraftBoard | null
  site?: () => string
  provider: string
  settings: () => Settings
  folder: () => string
  installed: (skill: string) => boolean
}

const WriterState = { Starting: 'starting', Working: 'working', Waiting: 'waiting', Needs: 'needs', Ended: 'ended', None: 'none' } as const
type WriterState = (typeof WriterState)[keyof typeof WriterState]
export type WriterView = { state: WriterState; agentId: string | null; name: string; isSession: boolean }

const SETTLE_MS = 5000

export type Create = { ask: string; skill?: string; repo?: string; images?: string[]; sprint?: string }

export type Written = Omit<AgentSave, 'version' | 'answering' | 'reply'> & { repo?: string }

const isWriter = (a: Pick<Agent, 'id' | 'formerIds' | 'kind' | 'title' | 'jobId'>, w: WriterLink): boolean => (w.isSession ? isIdOf(a, w.session) : isLinked(a, w))

const writerSkill = (v: Settings): string => v['tickets.write.skill']
const defaultWriterSkill = (): string => row('tickets.write.skill').default

const PLACEHOLDER = /\[Image #(\d+)\]/g

export const withPictures = (body: string, images: readonly string[]): string => body.replace(PLACEHOLDER, (all, n: string) => (images[Number(n) - 1] ? `![](${images[Number(n) - 1]})` : all))

const typeOf = (d: Draft, fields: TicketFields): IssueType | undefined => fields.types.find(t => t.id === d.fields.type) ?? fields.types.find(t => t.name.toLowerCase() === (d.fields.type ?? '').toLowerCase())

function chosenValue(d: Draft, fields: TicketFields, f: FieldSpec): string {
  const pick = d.fields.custom?.[f.id]?.trim()
  const value = optionFor(fields.types, f, pick || fields.defaults[f.id] || '') || pick || ''
  const isPick = f.kind === FieldKind.Team || f.kind === FieldKind.Choice
  return isPick && value === 'none' ? '' : value
}

export function ticketOf(d: Draft, fields: TicketFields): NewTicket | string {
  const v = current(d)
  if (!v) return 'the draft has no version yet'
  const type = typeOf(d, fields)
  if (!type) return d.fields.type ? `the board’s project has no issue type ${d.fields.type}` : 'pick a type'
  const sprint = d.fields.sprint === 'backlog' ? undefined : d.fields.sprint || fields.sprints.find(s => s.state === SprintState.Active)?.id
  const custom: Record<string, unknown> = {}
  const people: NonNullable<NewTicket['people']> = []
  for (const f of type.fields) {
    const value = f.kind ? chosenValue(d, fields, f) : ''
    if (!value) continue
    if (f.kind === FieldKind.Person) {
      people.push({ id: f.id, name: f.name, who: value, multi: f.multi })
      continue
    }
    const r = fieldValue(f, value)
    if ('err' in r) return r.err
    custom[f.id] = r.value
  }
  const t: NewTicket = {
    project: fields.project,
    type: type.id,
    title: v.title,
    body: withPictures(v.body, d.images),
    ...(d.fields.priority ? { priority: d.fields.priority } : {}),
    ...(d.fields.components?.length ? { components: d.fields.components } : {}),
    ...(d.fields.labels?.length ? { labels: d.fields.labels } : {}),
    ...(sprint ? { sprint, ...(type.sprint ? { sprintField: type.sprint.id } : {}) } : {}),
    ...(Object.keys(custom).length ? { custom } : {}),
    ...(people.length ? { people } : {}),
    images: d.images,
  }
  const gone = missingRequired(t, type)
  return gone.length ? `set ${gone.join(', ')} first` : t
}

const isRefusal = (status = 0): boolean => status >= 400 && status < 500

const filedIn = (t: NewTicket, fields: TicketFields, isOffSprint = false): { type?: string; sprint?: string } => {
  const type = fields.types.find(x => x.id === t.type)?.name
  const sprint = t.sprint && !isOffSprint ? fields.sprints.find(s => s.id === t.sprint)?.name : 'Backlog'
  return { ...(type ? { type } : {}), ...(sprint ? { sprint } : {}) }
}

export type DraftsService = ReturnType<typeof draftsService>

const titleOf = (d: Draft): string => current(d)?.title || brief(d.ask, 60)

export function draftsService(w: DraftWorld) {
  const filing = new Set<string>()
  const starting = new Set<string>()
  const triedAt = new Map<string, number>()
  const passed = steadyClock(w.now)
  const busyUntil = new Map<string, number>()
  const telling = new Set<string>()

  const need = (id: string): Draft => {
    const d = w.store.get(id)
    if (!d) throw new DraftRefused('not-found', `no draft ${id}`)
    return d
  }

  const elsewhere = ({ site }: Draft): string => {
    const now = w.site?.() ?? ''
    return site && now && site !== now ? t('tickets.notes.otherSite', { site }) : ''
  }

  const liveWriter = (d: Draft): Agent | undefined => w.agents()?.find(x => d.writer && isWriter(x, d.writer) && !x.stopped)
  const isResting = (a: Agent): boolean => a.state === AgentState.Done || a.state === AgentState.Idle

  function writerOf(d: Draft): WriterView {
    if (!d.writer) return { state: WriterState.None, agentId: null, name: '', isSession: false }
    const { name, at, session } = d.writer
    const isSession = !!d.writer.isSession
    const listed = w.agents()
    const a = liveWriter(d)
    const agentId = a?.id ?? null
    const isNew = !listed || (!isSession && isJustNow(at, STARTING_MS, w.now()))
    if (starting.has(d.id) || (isNew && (!a || (isResting(a) && a.since < at)))) return { state: WriterState.Starting, agentId, name, isSession }
    if (a && !isResting(a)) return { state: a.state === AgentState.Needs ? WriterState.Needs : WriterState.Working, agentId, name, isSession }
    if (a && isJustNow(a.since, SETTLE_MS, w.now())) return { state: WriterState.Working, agentId, name, isSession }
    const isWaiting = isSession ? !!a : session && !openNotes(d).length
    return { state: isWaiting ? WriterState.Waiting : WriterState.Ended, agentId, name, isSession }
  }

  const isAlive = (d: Draft): boolean => {
    const s = writerOf(d).state
    return s === WriterState.Working || s === WriterState.Needs || s === WriterState.Starting
  }

  async function startWriter(d: Draft, revise: boolean): Promise<Result<Draft>> {
    starting.add(d.id)
    triedAt.set(d.id, w.now())
    try {
      if (!d.writer?.isSession) return await launchWriter(d, revise)
      const told = await tellSession(d)
      if (told) return { ok: true, value: told }
      const now = w.store.get(d.id)
      const isStillAsked = now && isOpen(now) && !filing.has(d.id) && openNotes(now).length > 0
      return isStillAsked ? await launchWriter(now, revise) : { ok: true, value: now ?? d }
    } finally {
      starting.delete(d.id)
    }
  }

  async function tellOnce(a: Agent, prompt: string): Promise<Nudged> {
    if (telling.has(a.id)) return { how: Nudged.Busy, err: '' }
    telling.add(a.id)
    try {
      return await w.tell(a, prompt)
    } catch (err) {
      return { how: Nudged.Failed, err: errorMessage(err) }
    } finally {
      telling.delete(a.id)
    }
  }

  async function tellSession(d: Draft): Promise<Draft | null> {
    const a = liveWriter(d)
    if (!a || !d.writer) return null
    const at = w.now()
    const r = await tellOnce(a, draftNote(d.id))
    if (r.how === Nudged.Busy) {
      log[busyUntil.has(d.id) ? 'debug' : 'info']('draft session busy', { id: d.id, session: a.id })
      triedAt.delete(d.id)
      busyUntil.set(d.id, passed() + BUSY_MS)
      return w.store.get(d.id) ?? d
    }
    busyUntil.delete(d.id)
    if (r.how !== Nudged.Sent) {
      log.warn('draft session not told', { id: d.id, session: a.id, how: r.how, err: r.err })
      return null
    }
    log.info('draft session told', { id: d.id, session: a.id, ms: w.now() - at })
    const now = w.store.get(d.id)
    const next = { ...(now ?? d), writer: { ...d.writer, at } }
    if (now) w.store.put(next)
    return next
  }

  async function stopJob(id: string, job: string | null | undefined): Promise<void> {
    if (!job) return
    const { ok, err } = await w.stop(job).catch((e: unknown) => ({ ok: false, err: errorMessage(e) }))
    if (ok) log.info('draft writer stopped', { id, job })
    else log.warn('draft writer not stopped', { id, job, err })
  }

  async function resumeWriter(d: Draft, spec: DraftSpec, again: Again): Promise<WriterLink | null> {
    const live = liveWriter(d)
    const session = d.writer?.session ?? live?.id
    const cwd = d.writer?.cwd ?? spec.cwd
    await stopJob(d.id, live?.jobId)
    if (!session || !isDir(cwd) || !w.hasSession(session, cwd)) return null
    const at = w.now()
    const { err, name, jobId } = await w.start({ ...spec, cwd, coder: 'claude', resume: session }, again, titleOf(d))
    if (!err) return { name, at, session, cwd, ...(jobId ? { jobId } : {}) }
    log.warn('draft writer not resumed', { id: d.id, session, err })
    return null
  }

  async function launchWriter(d: Draft, revise: boolean): Promise<Result<Draft>> {
    const v = w.settings()
    const cwd = d.repo && isDir(d.repo) ? d.repo : w.folder()
    const lines = [
      `Draft: ${d.id} (${d.provider})`,
      `Board: ${d.board.name}`,
      d.repo ? `Repo: ${tilde(cwd)}` : `Folder: ${tilde(cwd)} (find the repo the ticket is about)`,
      revise ? `Open notes: ${openNotes(d).length}. Read them with get_ticket_draft.` : `Asked: ${d.ask.replace(/\s+/g, ' ')}`,
    ]
    const spec: DraftSpec = {
      kind: 'draft',
      id: d.id,
      coder: v['general.coder'],
      cwd,
      lines,
      revise,
      model: v['tickets.write.model'],
      effort: v['tickets.write.effort'],
      ...(d.skill && d.skill !== defaultWriterSkill() ? { skill: d.skill } : {}),
      images: d.images.map((path, i) => ({ n: i + 1, path })),
      name: `draft-${slug(current(d)?.title || d.ask)}`.slice(0, 60),
    }
    const again: Again = async () => {
      const now = w.store.get(d.id)
      if (revise && !(now && isOpen(now) && openNotes(now).length)) return { isOk: false, message: t('tickets.notes.notWriting', { title: titleOf(d) }) }
      if (!now) w.store.put(d)
      const r = await startWriter(need(d.id), revise)
      if (!r.ok && !revise) w.store.remove(d.id)
      return r.ok ? { isOk: true, message: t('tickets.notes.writing', { title: titleOf(d) }) } : { isOk: false, message: r.err }
    }
    const resumed = revise && !d.writer?.isSession ? await resumeWriter(d, spec, again) : null
    let link = resumed
    if (!link) {
      const at = w.now()
      const { err, name, jobId } = await w.start(spec, again, titleOf(d))
      if (err) {
        log.error('draft writer not started', { id: d.id, revise, err })
        return { ok: false, why: Why.Failed, err }
      }
      link = { name, at, cwd, ...(jobId ? { jobId } : {}) }
    }
    const now = w.store.get(d.id)
    const next = withWriter(now ?? d, link)
    if (now) w.store.put(next)
    else await stopJob(d.id, link.jobId)
    log.info('draft writer started', { id: d.id, revise, resumed: !!resumed, name: link.name, job: link.jobId })
    return { ok: true, value: next }
  }

  async function create(c: Create): Promise<Result<Draft>> {
    const ask = c.ask.trim()
    if (!ask) return { ok: false, why: Why.Failed, err: 'describe the ticket first' }
    const b = w.board()
    if (!b) return { ok: false, why: Why.Missing, err: 'choose a board in Tickets first' }
    const skill = c.skill || writerSkill(w.settings())
    if (skill !== defaultWriterSkill() && !w.installed(skill)) return { ok: false, why: Why.Failed, err: `the skill ${skill} isn’t installed` }
    const repo = c.repo ?? ''
    if (repo && !isDir(repo)) return { ok: false, why: Why.Failed, err: `${tilde(repo)} isn’t a folder` }
    const d = newDraft({ provider: w.provider, board: { id: b.id, name: b.name, project: '' }, ask, repo, skill, images: c.images ?? [], site: w.site?.(), ...(c.sprint ? { sprint: c.sprint } : {}) }, w.now())
    w.store.put(d)
    log.info('draft made', { id: d.id, skill, repo, images: d.images.length })
    const started = await startWriter(d, false)
    if (!started.ok) {
      w.store.remove(d.id)
      return started
    }
    return started
  }

  function createFromSession(caller: Pick<Agent, 'id' | 'title' | 'jobId' | 'cwd' | 'draftWriter'>, s: Written): Draft {
    if (caller.draftWriter) throw new DraftRefused('not-yours', 'You write one draft: save it with save_ticket_draft')
    const b = w.board()
    if (!b) throw new DraftRefused('not-set-up', 'choose a board in Tickets first')
    const repo = s.repo ?? ''
    if (repo && !(isAbsolute(repo) && isDir(repo))) throw new DraftRefused('invalid', `${tilde(repo)} isn’t a folder`)
    const made = newDraft({ provider: w.provider, board: { id: b.id, name: b.name, project: '' }, ask: s.title, repo, skill: writerSkill(w.settings()), images: [], site: w.site?.() }, w.now())
    const { title, body, fields, why } = s
    const link: WriterLink = { name: caller.title, at: w.now(), session: caller.id, cwd: caller.cwd, isSession: true, ...(caller.jobId ? { jobId: caller.jobId } : {}) }
    const d = saveByAgent(withWriter(made, link), { title, body, fields, why, version: 0 }, w.now())
    w.store.put(d)
    log.info('draft made', { id: d.id, by: 'session', session: caller.id, repo })
    return d
  }

  function saveFromAgent(id: string, caller: Pick<Agent, 'id' | 'kind' | 'title' | 'jobId'> | null, s: AgentSave): Draft {
    const d = need(id)
    if (caller && !(d.writer && isWriter(caller, d.writer))) throw new DraftRefused('not-yours', `${id} is written by another session`)
    const saved = saveByAgent(d, s, w.now())
    const next = caller && saved.writer ? { ...saved, writer: { ...saved.writer, session: caller.id } } : saved
    w.store.put(next)
    log.info('draft saved', { id, by: 'agent', version: current(next)?.n, state: next.state })
    return next
  }

  function edit(id: string, e: UserEdit): Draft {
    const next = editByUser(need(id), e, w.now())
    w.store.put(next)
    log.info('draft saved', { id, by: 'you', version: current(next)?.n })
    return next
  }

  async function note(id: string, n: NewNote): Promise<Result<Draft>> {
    const { draft } = addNote(need(id), n, w.now())
    w.store.put(draft)
    log.info('draft note added', { id, open: openNotes(draft).length, isReply: !!n.replyTo, version: current(draft)?.n })
    if (isAlive(draft)) return { ok: true, value: draft }
    return startWriter(draft, true)
  }

  const isUnheard = (d: Draft): boolean => {
    const since = [d.writer?.at ?? 0, triedAt.get(d.id) ?? 0]
    return openNotes(d).some(n => since.every(at => isAfter(n.at, at, w.now())))
  }

  async function wakeWriters(): Promise<void> {
    for (const { id } of w.store.all()) {
      const d = w.store.get(id)
      if (!d?.writer || !isOpen(d) || filing.has(d.id) || !isUnheard(d) || isAlive(d) || passed() < (busyUntil.get(d.id) ?? 0)) continue
      log[busyUntil.has(d.id) ? 'debug' : 'info']('draft note left over', { id: d.id, open: openNotes(d).length })
      await startWriter(d, true)
    }
  }

  async function file(id: string, version: number): Promise<Result<Draft>> {
    if (filing.has(id)) return { ok: false, why: Why.Failed, err: 'This draft is already being submitted' }
    const was = need(id)
    const away = elsewhere(was)
    if (away) return { ok: false, why: Why.Failed, err: away }
    const writer = w.writer(was.board.id)
    if (!writer) return { ok: false, why: Why.Missing, err: 'set up the Jira login and board in Tickets first' }
    const d = startFiling(was, version, w.now())
    const latest = (): Draft => w.store.get(id) ?? d
    filing.add(id)
    w.store.put(d)
    try {
      const f = await writer.fields()
      if (!f.ok) {
        w.store.put(filedRefused(latest(), RefusedBy.Dominus, f.err, w.now()))
        return f
      }
      const t = ticketOf(d, f.value)
      if (typeof t === 'string') {
        log.warn('draft not ready to file', { id, project: f.value.project, type: d.fields.type ?? '', err: t })
        w.store.put(filedRefused(latest(), RefusedBy.Dominus, t, w.now()))
        return { ok: false, why: Why.Failed, err: t }
      }
      const r = await writer.file(t)
      if (!r.ok) {
        const named = refusedFields(typeOf(d, f.value)?.fields ?? [], r.err, r.fields ?? [])
        const unsaid = named.filter(x => !r.err.toLowerCase().includes(x.name.toLowerCase())).map(x => x.name)
        const err = unsaid.length ? `${unsaid.join(', ')}: ${r.err}` : r.err
        const by = r.isUnsure ? RefusedBy.Unsure : isRefusal(r.status) ? RefusedBy.Tracker : RefusedBy.Dominus
        w.store.put(filedRefused(latest(), by, err, w.now(), named.map(x => x.id)))
        return { ...r, err }
      }
      const { key, url, attached, warnings, isOffSprint } = r.value
      const filed = { key, url, at: w.now(), attached, ...filedIn(t, f.value, isOffSprint), ...(warnings.length ? { warnings } : {}) }
      const done = filedOk({ ...latest(), board: { ...d.board, project: t.project } }, filed, !!find(w.settings().automations, App.Jira, 'filed', 'draft'))
      w.store.put(done)
      prune()
      log.info('draft filed', { id, key, warnings: warnings.length })
      return { ok: true, value: done }
    } catch (err) {
      w.store.put(filedRefused(latest(), RefusedBy.Dominus, errorMessage(err), w.now()))
      log.error('draft filing failed', { id, err: errorMessage(err) })
      return { ok: false, why: Why.Failed, err: errorMessage(err) }
    } finally {
      filing.delete(id)
    }
  }

  function prune(): void {
    const filed = w.store
      .all()
      .filter(d => d.state === DraftState.Filed)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    for (const d of filed.slice(FILED_KEPT)) w.store.remove(d.id)
  }

  function discard(id: string): Draft {
    const d = need(id)
    if (d.state === DraftState.Filed) throw new DraftRefused('filed', 'This draft was submitted: it stays in History')
    if (filing.has(id)) throw new DraftRefused('filing', 'This draft is being submitted')
    const isNew = d.writer && w.now() - d.writer.at < STARTING_MS
    const job = d.writer?.isSession ? null : (liveWriter(d)?.jobId ?? (isNew ? d.writer?.jobId : null))
    w.store.remove(id)
    log.info('draft discarded', { id })
    void stopJob(id, job)
    return d
  }

  function reopened(from: string, jobId: string): void {
    const relinked = <L extends { jobId?: string }>(link: L): L => (link.jobId === from ? { ...link, jobId } : link)
    for (const d of w.store.all()) {
      if (from === jobId || ![d.writer, ...d.earlier].some(link => link?.jobId === from)) continue
      w.store.put({ ...d, writer: d.writer && relinked(d.writer), earlier: d.earlier.map(relinked) })
      log.info('draft writer reopened', { id: d.id, from, job: jobId })
    }
  }

  function markSeen(id: string): void {
    const d = need(id)
    if (isUnseen(d)) w.store.put(seen(d))
  }

  function view(d: Draft) {
    const v = current(d)
    const labels = labelsOf(d.versions)
    return {
      id: d.id,
      provider: d.provider,
      board: d.board,
      ask: d.ask,
      repo: d.repo ? tilde(d.repo) : '',
      skill: d.skill,
      images: d.images,
      state: d.state,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      version: v?.n ?? 0,
      label: currentLabel(d),
      title: v?.title ?? '',
      body: v?.body ?? '',
      versions: d.versions.map((x, i) => ({ n: x.n, label: labels[i], by: x.by, at: x.at, why: x.why ?? '', from: x.from ?? d.versions[i - 1]?.n ?? 0 })),
      fields: d.fields,
      notes: d.notes,
      writer: writerOf(d),
      refused: d.refused ?? null,
      filed: d.filed ?? null,
      isUnseen: isUnseen(d),
    }
  }

  const sorted = () => w.store.all().sort((a, b) => b.updatedAt - a.updatedAt)

  return {
    create,
    createFromSession,
    saveFromAgent,
    edit,
    note,
    file,
    discard,
    reopened,
    markSeen,
    view,
    wakeWriters,
    get: (id: string) => need(id),
    list: () => sorted().map(view),
    open: () => sorted().filter(isOpen),
    unseen: () => w.store.all().filter(isUnseen).length,
    writerRead: (id: string): void => {
      const d = need(id)
      if (d.picked) w.store.put(readByWriter(d))
    },
    isFiling: (id: string) => filing.has(id),
    fields: async (fresh = false, id = ''): Promise<Result<TicketFields>> => {
      const d = id ? need(id) : null
      const away = d ? elsewhere(d) : ''
      if (away) return { ok: false, why: Why.Failed, err: away }
      const writer = w.writer(d?.board.id)
      return writer ? writer.fields(fresh) : { ok: false, why: Why.Missing, err: 'set up the Jira login and board in Tickets first' }
    },
    owns: (id: string, caller: Pick<Agent, 'id' | 'kind' | 'title' | 'jobId'>): boolean => {
      const d = w.store.get(id)
      return !!d?.writer && isWriter(caller, d.writer)
    },
    writtenBy: (caller: Pick<Agent, 'id' | 'kind' | 'title' | 'jobId' | 'draftWriter'>): string | undefined => (caller.draftWriter ? w.store.all().find(d => d.writer && isWriter(caller, d.writer))?.id : undefined),
    sweepKeep: (): Set<string> => new Set(w.store.all().flatMap(d => d.images)),
    fieldsOf: (id: string): DraftFields => need(id).fields,
  }
}
