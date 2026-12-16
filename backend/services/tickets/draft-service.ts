import { statSync } from 'node:fs'

import type { Agent } from '../../agents/classify.ts'
import { type DraftSpec, slug } from '../../agents/launch.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { tilde } from '../../core/paths.ts'
import { row } from '../../settings/catalog.ts'
import { find } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { type Link, isLinked } from './board.ts'
import {
  type AgentSave,
  type Draft,
  type DraftFields,
  DraftRefused,
  type DraftStore,
  type NewNote,
  type UserEdit,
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
  saveByAgent,
  seen,
  startFiling,
  withWriter,
} from './drafts.ts'
import { fieldValue, refusedFields } from './field-values.ts'
import { missingRequired } from './jira-writer.ts'
import { optionFor } from './options.ts'
import type { FieldSpec, IssueType, NewTicket, Result, Sprint, TicketFields, TicketWriter } from './tracker.ts'

const log = logger('drafts')

export const STARTING_MS = 45_000
const FILED_KEPT = 50

type DraftBoard = { id: string; name: string; sprint: Sprint | null }

export type DraftWorld = {
  store: DraftStore
  now: () => number
  agents: () => Agent[] | null
  start: (spec: DraftSpec) => Promise<{ err: string; name: string; jobId: string }>
  writer: () => TicketWriter | null
  board: () => DraftBoard | null
  provider: string
  settings: () => Settings
  folder: () => string
  installed: (skill: string) => boolean
}

export type WriterView = { state: 'starting' | 'working' | 'waiting' | 'needs' | 'ended' | 'none'; agentId: string | null; name: string }

const LISTEN_MS = 20_000

export type Create = { ask: string; skill?: string; repo?: string; images?: string[]; sprint?: string }

const writerSkill = (v: Settings): string => v['tickets.write.skill']
const defaultWriterSkill = (): string => row('tickets.write.skill').default

const isDir = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false

const PLACEHOLDER = /\[Image #(\d+)\]/g

export const withPictures = (body: string, images: readonly string[]): string => body.replace(PLACEHOLDER, (all, n: string) => (images[Number(n) - 1] ? `![](${images[Number(n) - 1]})` : all))

const typeOf = (d: Draft, fields: TicketFields): IssueType | undefined => fields.types.find(t => t.id === d.fields.type) ?? fields.types.find(t => t.name.toLowerCase() === (d.fields.type ?? '').toLowerCase())

function chosenValue(d: Draft, fields: TicketFields, f: FieldSpec): string {
  const pick = d.fields.custom?.[f.id]?.trim()
  const value = optionFor(fields.types, f, pick || fields.defaults[f.id] || '') || pick || ''
  const isPick = f.kind === 'team' || f.kind === 'ownTeam' || f.kind === 'choice'
  return isPick && value === 'none' ? '' : value
}

export function ticketOf(d: Draft, fields: TicketFields): NewTicket | string {
  const v = current(d)
  if (!v) return 'the draft has no version yet'
  const type = typeOf(d, fields)
  if (!type) return d.fields.type ? `the board's project has no issue type ${d.fields.type}` : 'pick a type'
  const sprint = d.fields.sprint === 'backlog' ? undefined : d.fields.sprint || fields.sprints.find(s => s.state === 'active')?.id
  const custom: Record<string, unknown> = {}
  const people: NonNullable<NewTicket['people']> = []
  for (const f of type.fields) {
    const value = f.kind ? chosenValue(d, fields, f) : ''
    if (!value) continue
    if (f.kind === 'person') {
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

export type DraftsService = ReturnType<typeof draftsService>

export function draftsService(w: DraftWorld) {
  const filing = new Set<string>()
  const listening = new Map<string, number>()
  const hears = (id: string): boolean => w.now() - (listening.get(id) ?? 0) < LISTEN_MS

  const need = (id: string): Draft => {
    const d = w.store.get(id)
    if (!d) throw new DraftRefused('not-found', `no draft ${id}`)
    return d
  }

  function writerOf(d: Draft): WriterView {
    if (!d.writer) return { state: 'none', agentId: null, name: '' }
    const listed = w.agents()
    const a = listed?.find(x => d.writer && isLinked(x, d.writer) && !x.stopped)
    if (a) return { state: a.state === 'needs' ? 'needs' : a.state === 'working' && !hears(d.id) ? 'working' : hears(d.id) ? 'waiting' : 'ended', agentId: a.id, name: d.writer.name }
    if (!listed || w.now() - d.writer.at < STARTING_MS) return { state: 'starting', agentId: null, name: d.writer.name }
    return { state: 'ended', agentId: null, name: d.writer.name }
  }

  const isAlive = (d: Draft): boolean => {
    const s = writerOf(d).state
    return s === 'working' || s === 'waiting' || s === 'needs' || s === 'starting'
  }

  async function startWriter(d: Draft, revise: boolean): Promise<Result<Draft>> {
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
      cwd,
      lines,
      revise,
      model: v['tickets.write.model'],
      effort: v['tickets.write.effort'],
      ...(d.skill && d.skill !== defaultWriterSkill() ? { skill: d.skill } : {}),
      images: d.images.map((path, i) => ({ n: i + 1, path })),
      name: `draft-${slug(current(d)?.title || d.ask)}`.slice(0, 60),
    }
    const { err, name, jobId } = await w.start(spec)
    if (err) {
      log.error('draft writer not started', { id: d.id, revise, err })
      return { ok: false, why: 'failed', err }
    }
    const link: Link = { name, at: w.now(), ...(jobId ? { jobId } : {}) }
    const next = withWriter(w.store.get(d.id) ?? d, link)
    w.store.put(next)
    log.info('draft writer started', { id: d.id, revise, name, job: jobId })
    return { ok: true, value: next }
  }

  async function create(c: Create): Promise<Result<Draft>> {
    const ask = c.ask.trim()
    if (!ask) return { ok: false, why: 'failed', err: 'describe the ticket first' }
    const b = w.board()
    if (!b) return { ok: false, why: 'missing', err: 'pick a board in Tickets first' }
    const skill = c.skill || writerSkill(w.settings())
    if (skill !== defaultWriterSkill() && !w.installed(skill)) return { ok: false, why: 'failed', err: `the skill ${skill} isn't installed` }
    const repo = c.repo ?? ''
    if (repo && !isDir(repo)) return { ok: false, why: 'failed', err: `${tilde(repo)} isn't a folder` }
    const d = newDraft({ provider: w.provider, board: { id: b.id, name: b.name, project: '' }, ask, repo, skill, images: c.images ?? [], ...(c.sprint ? { sprint: c.sprint } : {}) }, w.now())
    w.store.put(d)
    log.info('draft made', { id: d.id, skill, repo, images: d.images.length })
    const started = await startWriter(d, false)
    if (!started.ok) {
      w.store.remove(d.id)
      return started
    }
    return started
  }

  function saveFromAgent(id: string, caller: Pick<Agent, 'kind' | 'title' | 'jobId'> | null, s: AgentSave): Draft {
    const d = need(id)
    if (caller && !(d.writer && isLinked(caller, d.writer))) throw new DraftRefused('not-yours', `${id} is written by another session`)
    const next = saveByAgent(d, s, w.now())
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

  async function file(id: string, version: number): Promise<Result<Draft>> {
    if (filing.has(id)) return { ok: false, why: 'failed', err: `${id} is already being filed` }
    const writer = w.writer()
    if (!writer) return { ok: false, why: 'missing', err: 'set up the Jira login and board in Tickets first' }
    const d = startFiling(need(id), version, w.now())
    filing.add(id)
    w.store.put(d)
    try {
      const f = await writer.fields()
      if (!f.ok) {
        w.store.put(filedRefused(d, f.err, w.now()))
        return f
      }
      const t = ticketOf(d, f.value)
      if (typeof t === 'string') {
        log.warn('draft not ready to file', { id, project: f.value.project, type: d.fields.type ?? '', err: t })
        w.store.put(filedRefused(d, t, w.now()))
        return { ok: false, why: 'failed', err: t }
      }
      const r = await writer.file(t)
      if (!r.ok) {
        const named = refusedFields(typeOf(d, f.value)?.fields ?? [], r.err, r.fields ?? [])
        const unsaid = named.filter(x => !r.err.toLowerCase().includes(x.name.toLowerCase())).map(x => x.name)
        const err = unsaid.length ? `${unsaid.join(', ')}: ${r.err}` : r.err
        w.store.put(filedRefused(d, err, w.now(), named.map(x => x.id)))
        return { ...r, err }
      }
      const done = filedOk({ ...d, board: { ...d.board, project: t.project } }, { key: r.value.key, url: r.value.url, at: w.now(), attached: r.value.attached }, !!find(w.settings().automations, 'jira', 'filed', 'draft'))
      w.store.put(done)
      prune()
      log.info('draft filed', { id, key: r.value.key, warnings: r.value.warnings.length })
      return { ok: true, value: done }
    } catch (err) {
      w.store.put(filedRefused(d, errorMessage(err), w.now()))
      log.error('draft filing failed', { id, err: errorMessage(err) })
      return { ok: false, why: 'failed', err: errorMessage(err) }
    } finally {
      filing.delete(id)
    }
  }

  function prune(): void {
    const filed = w.store
      .all()
      .filter(d => d.state === 'filed')
      .sort((a, b) => b.updatedAt - a.updatedAt)
    for (const d of filed.slice(FILED_KEPT)) w.store.remove(d.id)
  }

  function discard(id: string): Draft {
    const d = need(id)
    if (d.state === 'filed') throw new DraftRefused('filed', `${id} is filed: it stays in History`)
    if (filing.has(id)) throw new DraftRefused('filing', `${id} is being filed`)
    w.store.remove(id)
    log.info('draft discarded', { id })
    return d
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
    saveFromAgent,
    edit,
    note,
    file,
    discard,
    markSeen,
    view,
    listen: (id: string): void => {
      need(id)
      listening.set(id, w.now())
    },
    get: (id: string) => need(id),
    list: () => sorted().map(view),
    open: () => sorted().filter(isOpen),
    unseen: () => w.store.all().filter(isUnseen).length,
    isFiling: (id: string) => filing.has(id),
    fields: (fresh = false): Promise<Result<TicketFields>> => {
      const writer = w.writer()
      return writer ? writer.fields(fresh) : Promise.resolve({ ok: false, why: 'missing', err: 'set up the Jira login and board in Tickets first' })
    },
    owns: (id: string, caller: Pick<Agent, 'kind' | 'title' | 'jobId'>): boolean => {
      const d = w.store.get(id)
      return !!d?.writer && isLinked(caller, d.writer)
    },
    sweepKeep: (): Set<string> => new Set(w.store.all().flatMap(d => d.images)),
    fieldsOf: (id: string): DraftFields => need(id).fields,
  }
}
