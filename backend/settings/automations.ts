import { isRecord } from '../core/json.ts'
import { type Vars, t } from '../core/text.ts'

export const APPS = ['jira', 'github', 'gitlab', 'sessions'] as const
export type App = (typeof APPS)[number]
export type ForgeApp = 'github' | 'gitlab'
const GATES = ['ask', 'agent', 'auto'] as const
export type Gate = (typeof GATES)[number]
type Picks = 'fixed' | 'people' | 'repos' | 'columns'

export type Rule = {
  readonly id: string
  readonly app: App
  readonly event: string
  readonly which: string
  readonly act: string
  readonly opt?: string
  readonly gate?: Gate
  readonly isOn: boolean
  readonly board?: string
}
export type Person = { readonly app: ForgeApp; readonly name: string; readonly isBot: boolean }

type Seed = Partial<Rule> & { which: string; act: string }
type Def = {
  id: string
  pick?: Picks
  which?: readonly string[]
  acts: readonly string[]
  pairs?: Readonly<Record<string, string>>
  opts?: Readonly<Record<string, readonly string[]>>
  sends?: readonly string[]
  sendsFor?: string
  gates?: readonly Gate[]
  isFirst?: boolean
  rest?: string
  seeds?: readonly Seed[]
}
export type Event = Def & { app: App; pick: Picks; which: readonly string[]; gates: readonly Gate[] }

export const REST = 'rest'
export const ME = 'me'
export const ANYONE = 'anyone'
export const personOf = (which: string): string => (which.startsWith('@') ? which.slice(1) : '')

const DAYS = ['7', '1', '14', '30']
const FIXES = ['report', 'fix']

const forge = (app: ForgeApp): Def[] => [
  { id: 'opened', pick: 'people', which: [ME, ANYONE], acts: ['monitor', 'review'], opts: { monitor: DAYS, review: DAYS }, seeds: [{ which: ME, act: 'monitor', isOn: false }] },
  { id: 'asked', which: [ME], acts: ['review', 'test'], seeds: [{ which: ME, act: 'review', isOn: false }] },
  { id: 'comment', pick: 'people', acts: ['fix', 'askFirst', 'reply', 'ignore'], sends: ['fix', 'askFirst', 'reply'], isFirst: true, rest: 'fix' },
  { id: 'answer', pick: 'people', acts: ['reply', 'leave'], sends: ['reply'], isFirst: true, rest: 'reply' },
  {
    id: 'behind',
    which: ['clean', 'conflict'],
    acts: ['rebase'],
    sends: ['rebase'],
    seeds: [
      { which: 'clean', act: 'rebase' },
      { which: 'conflict', act: 'rebase' },
    ],
  },
  { id: 'pushed', which: ['local'], acts: ['move'], sends: ['move'], seeds: [{ which: 'local', act: 'move' }] },
  { id: 'run', which: [ME], acts: ['watch'], seeds: [{ which: ME, act: 'watch' }] },
  { id: 'fails', which: ['monitored'], acts: ['fix'], sends: ['fix'], seeds: [{ which: 'monitored', act: 'fix' }] },
  {
    id: 'flaky',
    which: ['pr', 'pipeline'],
    acts: ['retry'],
    sends: ['retry'],
    seeds: [
      { which: 'pr', act: 'retry' },
      { which: 'pipeline', act: 'retry', gate: 'auto' },
    ],
  },
  ...(app === 'gitlab' ? [{ id: 'manual', which: ['pr'], acts: ['run'], sends: ['run'], seeds: [{ which: 'pr', act: 'run' }] }] : []),
  { id: 'deploy', acts: ['approve'], sends: ['approve'], gates: ['ask'], isFirst: true, rest: 'approve' },
  { id: 'open', pick: 'repos', acts: ['open'], sends: ['open'], isFirst: true, rest: 'open' },
  { id: 'byhand', pick: 'repos', acts: ['push'], sends: ['push'], isFirst: true, rest: 'push' },
  {
    id: 'merged',
    which: ['session', 'monitor'],
    acts: ['close', 'clean'],
    pairs: { session: 'close', monitor: 'clean' },
    seeds: [
      { which: 'session', act: 'close', isOn: false },
      { which: 'monitor', act: 'clean', isOn: false },
    ],
  },
  { id: 'closed', which: ['session'], acts: ['close'] },
]

const DEFS: Record<App, Def[]> = {
  jira: [
    { id: 'column', pick: 'columns', acts: ['work', 'review', 'test'], opts: { review: FIXES, test: FIXES } },
    { id: 'filed', which: ['draft'], acts: ['close'], seeds: [{ which: 'draft', act: 'close', isOn: false }] },
  ],
  github: forge('github'),
  gitlab: forge('gitlab'),
  sessions: [
    {
      id: 'ends',
      which: ['saved', 'unsaved'],
      acts: ['remove'],
      sends: ['remove'],
      sendsFor: 'unsaved',
      gates: ['ask', 'auto'],
      seeds: [
        { which: 'saved', act: 'remove', isOn: false },
        { which: 'unsaved', act: 'remove', isOn: false },
      ],
    },
  ],
}

export const EVENTS: readonly Event[] = APPS.flatMap(app => DEFS[app].map(d => ({ ...d, app, pick: d.pick ?? 'fixed', which: d.which ?? [], gates: d.gates ?? GATES })))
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
    ...(gates.length ? { gate: seed.gate ?? gates[0] } : {}),
    isOn: seed.isOn ?? true,
    ...(seed.board ? { board: seed.board } : {}),
  }
}

const restOf = (e: Event): Rule[] => (e.rest ? [ruleFor(e, { which: REST, act: e.rest })] : [])
export const SEEDS: readonly Rule[] = EVENTS.flatMap(e => [...(e.seeds ?? []).map(s => ruleFor(e, s)), ...restOf(e)])

const ID = /^[\w@:.[\]/-]{1,200}$/
export const USER = /^[a-z0-9_][\w.-]{0,254}(\[bot\])?$/i
const REPO = /^[a-z0-9.-]+(:\d{1,5})?(\/[\w.-]+){2,}$/i
const COLUMN = /^[\w-]{1,100}$/
const BOARD = /^\d{1,12}$/
const MOST_RULES = 300
const MOST_PEOPLE = 500

function isWhich(e: Event, which: string, board: unknown): boolean {
  if (which === REST) return !!e.rest
  if (e.pick === 'columns') return COLUMN.test(which) && typeof board === 'string' && BOARD.test(board)
  if (board !== undefined) return false
  if (e.which.includes(which)) return true
  if (e.pick === 'people') return USER.test(personOf(which))
  return e.pick === 'repos' && which.length <= 300 && REPO.test(which)
}

export function ruleOf(v: unknown): Rule | null {
  if (!isRecord(v)) return null
  const { id, which, act, opt, gate, isOn, board } = v
  const e = eventOf(v.app, v.event)
  if (!e || typeof id !== 'string' || !ID.test(id) || typeof isOn !== 'boolean' || typeof act !== 'string' || typeof which !== 'string') return null
  if (!isWhich(e, which, board) || !e.acts.includes(act) || (e.pairs && e.pairs[which] !== act) || (which === REST && !isOn)) return null
  const opts = e.opts?.[act]
  const gates = gatesFor(e, which, act)
  if (opts ? !opts.includes(opt as string) : opt !== undefined) return null
  if (gates.length ? !gates.includes(gate as Gate) : gate !== undefined) return null
  return ruleFor(e, { id, which, act, isOn, opt: opt as string | undefined, gate: gate as Gate | undefined, board: board as string | undefined })
}

const sameWhich = (e: Event, a: string, b: string): boolean => (e.pick === 'repos' ? a === b || sameRepo(a, b) : a.toLowerCase() === b.toLowerCase())
const sameRule = (e: Event, a: Rule, b: Rule): boolean => sameWhich(e, a.which, b.which) && a.board === b.board && (!!e.isFirst || a.act === b.act)

function tidy(rules: readonly Rule[]): Rule[] {
  return EVENTS.flatMap(e => {
    const mine: Rule[] = []
    for (const r of rules) if (r.app === e.app && r.event === e.id && !mine.some(x => x.id === r.id || sameRule(e, x, r))) mine.push(r)
    const rest = mine.filter(r => r.which === REST)
    return [...mine.filter(r => r.which !== REST), ...(rest.length ? rest : restOf(e))]
  })
}

export const rulesOf = (v: unknown): readonly Rule[] => (Array.isArray(v) ? tidy(v.map(ruleOf).filter((r): r is Rule => r !== null)) : SEEDS)

export const isRules = (v: unknown): v is readonly Rule[] => Array.isArray(v) && v.length <= MOST_RULES && JSON.stringify(rulesOf(v)) === JSON.stringify(v)

export function putEvent(rules: readonly Rule[], e: Event, mine: readonly Rule[], board?: string): Rule[] {
  const isHere = (r: Rule): boolean => r.app === e.app && r.event === e.id && (board === undefined || r.board === board)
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

export const appOf = (f: 'gh' | 'gl'): ForgeApp => (f === 'gh' ? 'github' : 'gitlab')

const wordsFor = (app: App): Vars => ({ Run: app === 'gitlab' ? 'Pipeline' : 'Run' })
const eventText = (e: Event, path: string): string => t(`automations.events.${e.app === 'gitlab' || e.app === 'github' ? 'forge' : e.app}.${e.id}.${path}`, wordsFor(e.app))
export const appName = (app: App): string => t(`automations.apps.${app}`)
export const placeOf = (e: Pick<Rule, 'app' | 'event'>): string => {
  const known = eventOf(e.app, e.event)
  return [t('automations.name'), appName(e.app), known ? eventText(known, 'name') : e.event].join(' › ')
}
export const ruleName = (r: Rule): string => (r.which.startsWith('@') || r.which.includes('/') ? `${placeOf(r)} (${r.which.replace(/^@/, '')})` : placeOf(r))

const optLabel = (e: Event, value: string): string => (e.id === 'opened' ? t('automations.age', { n: Number(value) }) : t(`automations.fixes.${value}`))

export const eventView = (e: Event) => ({
  id: e.id,
  name: eventText(e, 'name'),
  hint: eventText(e, 'hint'),
  pick: e.pick,
  which: e.which.map(value => ({ value, label: eventText(e, `which.${value}`), ...(e.pairs ? { act: e.pairs[value] } : {}) })),
  rest: e.rest ? { alone: eventText(e, 'rest'), others: eventText(e, 'others') } : null,
  isFirst: !!e.isFirst,
  acts: e.acts.map(value => ({ value, label: eventText(e, `acts.${value}`), opts: (e.opts?.[value] ?? []).map(v => ({ value: v, label: optLabel(e, v) })), sends: !!e.sends?.includes(value) })),
  sendsFor: e.sendsFor ?? null,
  gates: e.gates.map(value => ({ value, label: t(`automations.gates.${e.gates.length === 1 ? 'locked' : value}`) })),
})
