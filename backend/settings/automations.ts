import { isRecord } from '../core/json.ts'
import { type Vars, t } from '../core/text.ts'
import { ForgeId } from '../core/forge.ts'
import { SCOPES, Scope, isScope } from '../core/scope.ts'

export const App = { Jira: 'jira', Github: 'github', Gitlab: 'gitlab' } as const
export type App = (typeof App)[keyof typeof App]
export const APPS: readonly App[] = Object.values(App)
export const ForgeApp = { Github: 'github', Gitlab: 'gitlab' } as const
export type ForgeApp = (typeof ForgeApp)[keyof typeof ForgeApp]
export const Gate = { Ask: 'ask', Agent: 'agent', Auto: 'auto' } as const
export type Gate = (typeof Gate)[keyof typeof Gate]
const GATES: readonly Gate[] = Object.values(Gate)
export const Policy = { ...Gate, Off: 'off' } as const
export type Policy = (typeof Policy)[keyof typeof Policy]
export const Picks = { Fixed: 'fixed', People: 'people', Repos: 'repos', Columns: 'columns' } as const
export type Picks = (typeof Picks)[keyof typeof Picks]

export type Rule = {
  readonly id: string
  readonly app: App
  readonly event: string
  readonly which: string
  readonly act: string
  readonly opt?: string
  readonly scope?: Scope
  readonly env?: string
  readonly gate?: Gate
  readonly isOn: boolean
  readonly board?: string
  readonly site?: string
}
export type Person = { readonly app: ForgeApp; readonly name: string; readonly isBot: boolean }

type Seed = Partial<Rule> & { which: string; act: string }
const ENV = /^[0-9a-f]{12}$/
type Def = {
  id: string
  group: string
  pick?: Picks
  which?: readonly string[]
  acts: readonly string[]
  pairs?: Readonly<Record<string, string>>
  opts?: Readonly<Record<string, readonly string[]>>
  field?: 'age' | 'may' | 'how' | 'until'
  envFor?: readonly string[]
  scopeFor?: readonly string[]
  scopeStart?: Scope
  off?: string
  sends?: readonly string[]
  sendsFor?: string
  gates?: readonly Gate[]
  isFirst?: boolean
  rest?: string
  isAdded?: boolean
  seeds?: readonly Seed[]
}
export type Event = Def & { app: App; pick: Picks; which: readonly string[]; gates: readonly Gate[] }
export type EnvChoice = { readonly id: string; readonly name: string }

export const REST = 'rest'
export const ME = 'me'
export const ANYONE = 'anyone'
export const personOf = (which: string): string => (which.startsWith('@') ? which.slice(1) : '')

const DAYS = ['7', '1', '14', '30']
const FIXES = ['report', 'fix']
export const FollowUntil = { Finishes: 'finishes', Passes: 'passes', Fails: 'fails' } as const
export type FollowUntil = (typeof FollowUntil)[keyof typeof FollowUntil]

const forge = (app: ForgeApp): Def[] => [
  {
    id: 'opened',
    group: 'new',
    pick: Picks.People,
    which: [ME, ANYONE],
    acts: ['monitor', 'review'],
    opts: { monitor: DAYS, review: DAYS },
    field: 'age',
    scopeFor: ['review'],
    scopeStart: Scope.Review,
    envFor: ['review'],
    seeds: [{ which: ME, act: 'monitor', isOn: false }],
  },
  { id: 'asked', group: 'new', which: [ME], acts: ['review'], scopeFor: ['review'], scopeStart: Scope.Review, envFor: ['review'], seeds: [{ which: ME, act: 'review', isOn: false }] },
  { id: 'comment', group: 'comments', pick: Picks.People, acts: ['fix', 'askFirst', 'reply', 'ignore'], field: 'how', off: 'ignore', sends: ['fix', 'askFirst', 'reply'], isFirst: true, rest: 'fix' },
  { id: 'answer', group: 'comments', pick: Picks.People, acts: ['reply', 'leave'], off: 'leave', sends: ['reply'], isFirst: true, rest: 'reply' },
  {
    id: 'behind',
    group: 'current',
    which: ['clean', 'conflict'],
    acts: ['rebase'],
    sends: ['rebase'],
    seeds: [
      { which: 'clean', act: 'rebase' },
      { which: 'conflict', act: 'rebase' },
    ],
  },
  { id: 'pushed', group: 'current', which: ['local'], acts: ['move'], sends: ['move'], seeds: [{ which: 'local', act: 'move' }] },
  { id: 'run', group: 'runs', which: [ME], acts: ['watch'], seeds: [{ which: ME, act: 'watch' }] },
  {
    id: 'after',
    group: 'runs',
    which: ['monitored'],
    acts: ['follow'],
    opts: { follow: Object.values(FollowUntil) },
    field: 'until',
    sends: ['follow'],
    gates: [Gate.Ask, Gate.Auto],
    seeds: [{ which: 'monitored', act: 'follow', isOn: false }],
  },
  { id: 'fails', group: 'runs', which: ['monitored'], acts: ['fix'], sends: ['fix'], seeds: [{ which: 'monitored', act: 'fix' }] },
  { id: 'red', group: 'runs', which: ['main'], acts: ['tell'], isAdded: true, seeds: [{ which: 'main', act: 'tell' }] },
  {
    id: 'flaky',
    group: 'runs',
    which: ['pr', 'pipeline'],
    acts: ['retry'],
    sends: ['retry'],
    seeds: [
      { which: 'pr', act: 'retry' },
      { which: 'pipeline', act: 'retry', gate: Gate.Auto },
    ],
  },
  ...(app === ForgeApp.Gitlab ? [{ id: 'manual', group: 'runs', which: ['pr'], acts: ['run'], sends: ['run'], seeds: [{ which: 'pr', act: 'run' }] }] : []),
  { id: 'deploy', group: 'runs', acts: ['approve'], sends: ['approve'], gates: [Gate.Ask], isFirst: true, rest: 'approve' },
  { id: 'open', group: 'pushes', pick: Picks.Repos, acts: ['open'], sends: ['open'], isFirst: true, rest: 'open' },
  { id: 'byhand', group: 'pushes', pick: Picks.Repos, acts: ['push'], sends: ['push'], isFirst: true, rest: 'push' },
  {
    id: 'merged',
    group: 'cleanup',
    which: ['session', 'monitor'],
    acts: ['close', 'clean'],
    pairs: { session: 'close', monitor: 'clean' },
    seeds: [
      { which: 'session', act: 'close', isOn: false },
      { which: 'monitor', act: 'clean', isOn: false },
    ],
  },
  { id: 'closed', group: 'cleanup', which: ['session'], acts: ['close'] },
  {
    id: 'ends',
    group: 'cleanup',
    which: ['saved', 'unsaved'],
    acts: ['remove'],
    sends: ['remove'],
    sendsFor: 'unsaved',
    gates: [Gate.Ask, Gate.Auto],
    seeds: [
      { which: 'saved', act: 'remove', isOn: false },
      { which: 'unsaved', act: 'remove', isOn: false },
    ],
  },
]

const DEFS: Record<App, Def[]> = {
  jira: [
    { id: 'column', group: 'tickets', pick: Picks.Columns, acts: ['work', 'review'], opts: { review: FIXES }, field: 'may', scopeFor: ['review'], envFor: ['review', 'work'] },
    { id: 'comment', group: 'ticketComments', acts: ['post'], sends: ['post'], isFirst: true, rest: 'post' },
    { id: 'filed', group: 'drafts', which: ['draft'], acts: ['close'], seeds: [{ which: 'draft', act: 'close', isOn: false }] },
  ],
  github: forge(ForgeApp.Github),
  gitlab: forge(ForgeApp.Gitlab),
}

export const EVENTS: readonly Event[] = APPS.flatMap(app => DEFS[app].map(d => ({ ...d, app, pick: d.pick ?? Picks.Fixed, which: d.which ?? [], gates: d.gates ?? GATES })))
export const eventOf = (app: unknown, id: unknown): Event | undefined => EVENTS.find(e => e.app === app && e.id === id)

const gatesFor = (e: Event, which: string, act: string): readonly Gate[] => (e.sends?.includes(act) && (!e.sendsFor || e.sendsFor === which) ? e.gates : [])

export function ruleFor(e: Event, seed: Seed): Rule {
  const gates = gatesFor(e, seed.which, seed.act)
  const opts = e.opts?.[seed.act]
  return {
    id: seed.id ?? `${e.app}-${e.id}-${seed.which}-${seed.act}`,
    app: e.app,
    event: e.id,
    which: seed.which,
    act: seed.act,
    ...(opts ? { opt: seed.opt ?? opts[0] } : {}),
    ...(e.scopeFor?.includes(seed.act) ? { scope: seed.scope ?? e.scopeStart ?? Scope.Both } : {}),
    ...(seed.env && e.envFor?.includes(seed.act) ? { env: seed.env } : {}),
    ...(gates.length ? { gate: seed.gate ?? gates[0] } : {}),
    isOn: seed.isOn ?? true,
    ...(seed.board ? { board: seed.board } : {}),
    ...(seed.site ? { site: seed.site } : {}),
  }
}

const restOf = (e: Event): Rule[] => (e.rest ? [ruleFor(e, { which: REST, act: e.rest })] : [])
export const SEEDS: readonly Rule[] = EVENTS.flatMap(e => [...(e.seeds ?? []).map(s => ruleFor(e, s)), ...restOf(e)])

const ID = /^[\w@:.[\]/-]{1,200}$/
export const USER = /^[a-z0-9_][\w.-]{0,254}(\[bot\])?$/i
const REPO = /^[a-z0-9.-]+(:\d{1,5})?(\/[\w.-]+){2,}$/i
const COLUMN = /^[\w-]{1,100}$/
const BOARD = /^\d{1,12}$/
const SITE = /^[^\s/]{1,260}$/
const MOST_RULES = 300
const MOST_PEOPLE = 500

function isWhich(e: Event, which: string, board: unknown): boolean {
  if (which === REST) return !!e.rest
  if (e.pick === Picks.Columns) return COLUMN.test(which) && typeof board === 'string' && BOARD.test(board)
  if (board !== undefined) return false
  if (e.which.includes(which)) return true
  if (e.pick === Picks.People) return USER.test(personOf(which))
  return e.pick === Picks.Repos && which.length <= 300 && REPO.test(which)
}

export function ruleOf(v: unknown): Rule | null {
  if (!isRecord(v)) return null
  const { id, which, act, opt, scope, env, gate, isOn, board, site } = v
  const e = eventOf(v.app, v.event)
  if (!e || typeof id !== 'string' || !ID.test(id) || typeof isOn !== 'boolean' || typeof act !== 'string' || typeof which !== 'string') return null
  if (!isWhich(e, which, board) || !e.acts.includes(act) || (e.pairs && e.pairs[which] !== act) || (e.isFirst && !isOn)) return null
  const opts = e.opts?.[act]
  const gates = gatesFor(e, which, act)
  if (opts ? !opts.includes(opt as string) : opt !== undefined) return null
  if (scope !== undefined && (!isScope(scope) || !e.scopeFor?.includes(act))) return null
  if (env !== undefined && (typeof env !== 'string' || !ENV.test(env) || !e.envFor?.includes(act))) return null
  if (gates.length ? !gates.includes(gate as Gate) : gate !== undefined) return null
  if (site !== undefined && (typeof site !== 'string' || !SITE.test(site) || e.pick !== Picks.Columns)) return null
  return ruleFor(e, { id, which, act, isOn, opt: opt as string | undefined, scope: scope as Scope | undefined, env: env as string | undefined, gate: gate as Gate | undefined, board: board as string | undefined, site: site as string | undefined })
}

const sameWhich = (e: Event, a: string, b: string): boolean => (e.pick === Picks.Repos ? a === b || sameRepo(a, b) : a.toLowerCase() === b.toLowerCase())
const sameRule = (e: Event, a: Rule, b: Rule): boolean => sameWhich(e, a.which, b.which) && a.board === b.board && a.site === b.site && (!!e.isFirst || a.act === b.act)

function tidy(rules: readonly Rule[]): Rule[] {
  return EVENTS.flatMap(e => {
    const mine: Rule[] = []
    for (const r of rules) if (r.app === e.app && r.event === e.id && !mine.some(x => x.id === r.id || sameRule(e, x, r))) mine.push(r)
    if (e.isAdded && !mine.length) return (e.seeds ?? []).map(x => ruleFor(e, x))
    const rest = mine.filter(r => r.which === REST)
    return [...mine.filter(r => r.which !== REST), ...(rest.length ? rest : restOf(e))]
  })
}

const OLD_SESSIONS = 'sessions'
const perForge = (v: unknown): unknown[] =>
  isRecord(v) && v.app === OLD_SESSIONS && v.event === 'ends' ? Object.values(ForgeApp).map(app => ({ ...v, app, id: `${app}-ends-${String(v.which)}-remove` })) : [v]

export const rulesOf = (v: unknown): readonly Rule[] => (Array.isArray(v) ? tidy(v.flatMap(perForge).map(ruleOf).filter((r): r is Rule => r !== null)) : SEEDS)

export const isRules = (v: unknown): v is readonly Rule[] => Array.isArray(v) && v.length <= MOST_RULES && JSON.stringify(rulesOf(v)) === JSON.stringify(v)

export function putEvent(rules: readonly Rule[], e: Event, mine: readonly Rule[], board?: string, isKept: (r: Rule) => boolean = () => false): Rule[] {
  const isHere = (r: Rule): boolean => r.app === e.app && r.event === e.id && (board === undefined || r.board === board) && !isKept(r)
  return tidy([...rules.filter(r => !isHere(r)), ...mine])
}

const isPerson = (v: unknown): v is Person => isRecord(v) && (v.app === 'github' || v.app === 'gitlab') && typeof v.name === 'string' && USER.test(v.name) && typeof v.isBot === 'boolean'
export const peopleOf = (v: unknown): readonly Person[] => (Array.isArray(v) ? v.filter(isPerson) : [])
export const isPeople = (v: unknown): v is readonly Person[] => Array.isArray(v) && v.length <= MOST_PEOPLE && v.every(isPerson)

const loginOf = (name: string): string => name.toLowerCase().replace(/\[bot\]$/, '')
export const sameLogin = (a: string, b: string): boolean => !!a && !!b && loginOf(a) === loginOf(b)

export const live = (rules: readonly Rule[], app: App, event: string): Rule[] => rules.filter(r => r.isOn && r.app === app && r.event === event)
export const find = (rules: readonly Rule[], app: App, event: string, which: string): Rule | undefined => live(rules, app, event).find(r => r.which === which)
export const byPerson = (rules: readonly Rule[], app: ForgeApp, event: string, name: string): Rule | undefined =>
  live(rules, app, event).find(r => r.which === REST || sameLogin(personOf(r.which), name))
const bareHost = (repo: string): string => repo.toLowerCase().replace(/^([^/:]+):\d+\//, '$1/')
export const sameRepo = (a: string, b: string): boolean => !!a && !!b && bareHost(a) === bareHost(b)
export const byRepo = (rules: readonly Rule[], app: ForgeApp, event: string, repo: string): Rule | undefined =>
  live(rules, app, event).find(r => r.which === REST || sameRepo(r.which, repo))

export const appOf = (f: 'gh' | 'gl'): ForgeApp => (f === ForgeId.Gh ? ForgeApp.Github : ForgeApp.Gitlab)

const TEXT_OF: Record<App, string> = { jira: 'jira', github: 'forge', gitlab: 'forge' }
const wordsFor = (app: App): Vars => ({ app: appName(app), ...(app === App.Gitlab ? { Runs: 'Pipelines', runs: 'pipelines', run: 'pipeline' } : { Runs: 'Runs', runs: 'runs', run: 'run' }) })

type Topic = { id: string; e: Event; which: string; act: string }

function topicsOf(e: Event): Topic[] {
  if (e.isFirst) return [{ id: e.id, e, which: e.pick === Picks.Fixed ? REST : '', act: e.rest ?? e.acts[0] }]
  const whiches = e.pick === Picks.Fixed ? e.which : ['']
  const all = whiches.flatMap(which => (e.pairs ? [e.pairs[which]] : e.acts).map(act => ({ which, act })))
  return all.map(o => ({ ...o, e, id: all.length === 1 ? e.id : `${e.id}-${whiches.length > 1 ? o.which : o.act}` }))
}

const topicText = (o: Topic, path: 'name' | 'about'): string => t(`automations.topics.${TEXT_OF[o.e.app]}.${o.id}.${path}`, wordsFor(o.e.app))
const groupName = (e: Event): string => t(`automations.groups.${e.group}`, wordsFor(e.app))
export const appName = (app: App): string => t(`automations.apps.${app}`)

export type Place = Pick<Rule, 'app' | 'event'> & Partial<Pick<Rule, 'which' | 'act'>>
export function placeOf(p: Place): string {
  const e = eventOf(p.app, p.event)
  const fits = e ? topicsOf(e).filter(o => e.isFirst || ((!o.which || p.which === undefined || o.which === p.which) && (p.act === undefined || o.act === p.act))) : []
  const what = fits.length === 1 ? topicText(fits[0], 'name') : e ? groupName(e) : p.event
  return [t('automations.name'), appName(p.app), what].join(' › ')
}
export const ruleName = (r: Rule): string => (r.which.startsWith('@') || r.which.includes('/') ? `${placeOf(r)} (${r.which.replace(/^@/, '')})` : placeOf(r))

const FieldOf = { Act: 'act', Opt: 'opt', Scope: 'scope', Env: 'env' } as const
type FieldOf = (typeof FieldOf)[keyof typeof FieldOf]
type Field = { id: string; name: string; of: FieldOf; start: string; options: { value: string; label: string }[] }

function envField({ e, act }: Topic, envs: readonly EnvChoice[]): Field[] {
  if (!e.envFor?.includes(act)) return []
  const none = { value: '', label: t('automations.fields.env.none') }
  return [{ id: 'env', name: t('automations.fields.env.name'), of: 'env', start: '', options: [none, ...envs.map(x => ({ value: x.id, label: x.name }))] }]
}

function chosenFields({ e, act }: Topic): Field[] {
  if (!e.field) return []
  const of = e.isFirst ? 'act' : 'opt'
  const values = e.isFirst ? e.acts.filter(a => a !== e.off) : (e.opts?.[act] ?? [])
  if (!values.length) return []
  const label = (v: string): string => (e.field === 'age' ? t('automations.age', { n: Number(v) }) : t(`automations.fields.${e.field}.${v}`))
  const sorted = e.field === 'age' ? [...values].sort((a, b) => Number(a) - Number(b)) : values
  return [{ id: e.field, name: t(`automations.fields.${e.field}.name`), of, start: values[0], options: sorted.map(value => ({ value, label: label(value) })) }]
}

function scopeField({ e, act }: Topic): Field[] {
  if (!e.scopeFor?.includes(act)) return []
  const options = SCOPES.map(value => ({ value, label: t(`automations.fields.scope.${value}`) }))
  return [{ id: 'scope', name: t('automations.fields.scope.name'), of: 'scope', start: e.scopeStart ?? Scope.Both, options }]
}

const fieldsOf = (o: Topic, envs: readonly EnvChoice[]): Field[] => [...scopeField(o), ...chosenFields(o), ...envField(o, envs)]

function answersOf({ e, which, act }: Topic) {
  const gates = gatesFor(e, which, act)
  if (!gates.length) return []
  const canBeOff = e.off !== undefined || !e.isFirst
  const values: readonly Policy[] = canBeOff ? [Policy.Off, ...gates] : gates
  return values.map(value => ({ value, label: t(`automations.gates.${gates.length === 1 ? 'locked' : value}.name`), about: t(`automations.gates.${value}.about`) }))
}

function topicView(o: Topic, envs: readonly EnvChoice[]) {
  const { e } = o
  const kind = e.pick === Picks.People || e.pick === Picks.Repos ? e.pick : null
  const last = e.which.includes(ANYONE) ? ANYONE : REST
  return {
    id: o.id,
    event: e.id,
    name: topicText(o, 'name'),
    about: topicText(o, 'about'),
    pick: e.pick,
    which: o.which,
    act: o.act,
    off: e.off ?? null,
    first: e.pick === Picks.People && e.which.includes(ME) ? { value: ME, label: t('automations.me') } : null,
    last: kind ? { value: last, alone: t(`automations.${kind}.${last === ANYONE ? 'others' : 'alone'}`), others: t(`automations.${kind}.others`) } : null,
    fields: fieldsOf(o, envs),
    answers: answersOf(o),
  }
}

export function groupsOf(app: App, envs: readonly EnvChoice[] = []) {
  const out: { name: string; topics: ReturnType<typeof topicView>[] }[] = []
  for (const e of EVENTS.filter(x => x.app === app)) {
    const name = groupName(e)
    const topics = topicsOf(e).map(o => topicView(o, envs))
    const had = out.find(g => g.name === name)
    if (had) had.topics.push(...topics)
    else out.push({ name, topics })
  }
  return out
}
