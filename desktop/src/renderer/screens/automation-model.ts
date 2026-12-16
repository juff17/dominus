export type App = 'jira' | 'github' | 'gitlab' | 'sessions'
export type ForgeApp = 'github' | 'gitlab'
export type Gate = 'ask' | 'agent' | 'auto'
export type Rule = { id: string; app: App; event: string; which: string; act: string; opt?: string; gate?: Gate; isOn: boolean; board?: string }
export type Choice = { value: string; label: string }
type Act = Choice & { opts: Choice[]; sends: boolean }
export type Event = {
  id: string
  name: string
  hint: string
  pick: 'fixed' | 'people' | 'repos' | 'columns'
  which: (Choice & { act?: string })[]
  rest: { alone: string; others: string } | null
  isFirst: boolean
  acts: Act[]
  sendsFor: string | null
  gates: { value: Gate; label: string }[]
}
export type Person = { name: string; isBot: boolean }
export type View = {
  apps: { id: App; name: string; where: string[]; events: Event[] }[]
  rules: Rule[]
  savedAt: number
  board: { id: string; name: string; columns: { id: string; name: string }[] } | null
  people: Record<ForgeApp, Person[]>
  repos: Record<ForgeApp, string[]>
}
export type Show = 'all' | 'asks' | 'auto'
export type Draft = { which: string; act: string; opt?: string; gate?: Gate }

export const REST = 'rest'
export const newer = (read: View, put: View | null): View => (put && put.savedAt > read.savedAt ? put : read)
export const isForge = (app: App): app is ForgeApp => app === 'github' || app === 'gitlab'

export const asks = (r: Rule): boolean => r.isOn && r.gate === 'ask'
export const goesOut = (r: Rule): boolean => r.isOn && (r.gate === 'auto' || r.gate === 'agent')
export const fits = (r: Rule, show: Show): boolean => show === 'all' || (show === 'asks' ? asks(r) : goesOut(r))

const isHere = (v: View, r: Rule): boolean => r.app !== 'jira' || r.event !== 'column' || r.board === v.board?.id
export const shownRules = (v: View): Rule[] => v.rules.filter(r => isHere(v, r))
export const rulesOf = (v: View, app: App, e: Event): Rule[] => shownRules(v).filter(r => r.app === app && r.event === e.id)

const actOf = (e: Event, act: string): Act | undefined => e.acts.find(a => a.value === act)
export const actsFor = (e: Event, which: string): Act[] => {
  const only = e.which.find(w => w.value === which)?.act
  return only ? e.acts.filter(a => a.value === only) : e.acts
}
const sends = (e: Event, which: string, act: string): boolean => !!actOf(e, act)?.sends && (!e.sendsFor || e.sendsFor === which)

export function fill(e: Event, d: Draft): Draft {
  const acts = actsFor(e, d.which)
  const act = acts.some(a => a.value === d.act) ? d.act : (acts[0]?.value ?? '')
  const opts = actOf(e, act)?.opts ?? []
  return {
    which: d.which,
    act,
    ...(opts.length ? { opt: opts.some(o => o.value === d.opt) ? d.opt : opts[0].value } : {}),
    ...(sends(e, d.which, act) ? { gate: d.gate ?? e.gates[0].value } : {}),
  }
}

export const changed = (e: Event, r: Rule, edit: Partial<Draft>): Rule => ({ id: r.id, app: r.app, event: r.event, ...fill(e, { ...r, ...edit }), isOn: r.isOn, ...(r.board ? { board: r.board } : {}) })

export const isTaken = (e: Event, mine: readonly Rule[], d: Draft, except = ''): boolean =>
  mine.some(r => r.id !== except && r.which.toLowerCase() === d.which.toLowerCase() && (e.isFirst || r.act === d.act))

const repoName = (repo: string, all: readonly string[]): string => {
  const hosts = new Set(all.map(r => r.split('/')[0]))
  return hosts.size > 1 ? repo : repo.split('/').slice(1).join('/')
}

export function whichLabel(v: View, app: App, e: Event, which: string, others = false): string {
  if (which === REST) return (others ? e.rest?.others : e.rest?.alone) ?? ''
  const fixed = e.which.find(w => w.value === which)
  if (fixed) return fixed.label
  if (e.pick === 'people') return `by ${which.slice(1)}`
  if (e.pick === 'repos') return `in ${repoName(which, isForge(app) ? [...v.repos[app], which] : [which])}`
  return v.board?.columns.find(c => c.id === which)?.name ?? `a column no longer on the board (${which})`
}

export function whichChoices(v: View, app: App, e: Event): Choice[] {
  const label = (value: string): Choice => ({ value, label: whichLabel(v, app, e, value) })
  if (e.pick === 'columns') return v.board?.columns.map(c => label(c.id)) ?? []
  if (e.pick === 'repos') return isForge(app) ? v.repos[app].map(label) : []
  if (e.pick === 'fixed') return e.which
  const used = new Map<string, string>()
  for (const r of v.rules) if (r.app === app && r.which.startsWith('@') && !used.has(r.which.toLowerCase())) used.set(r.which.toLowerCase(), r.which)
  return [...e.which, ...[...used.values()].map(label)]
}

export function canAdd(v: View, app: App, e: Event): boolean {
  if (e.pick === 'people') return true
  const mine = rulesOf(v, app, e)
  return whichChoices(v, app, e).some(w => actsFor(e, w.value).some(a => !isTaken(e, mine, { which: w.value, act: a.value })))
}

export function firstDraft(v: View, app: App, e: Event): Draft {
  const mine = rulesOf(v, app, e)
  const open = whichChoices(v, app, e).flatMap(w => actsFor(e, w.value).map(a => ({ which: w.value, act: a.value }))).filter(d => !isTaken(e, mine, d))
  const isOneWhich = new Set(open.map(d => d.which)).size === 1
  return fill(e, isOneWhich && e.pick !== 'people' ? open[0] : { which: '', act: e.acts[0].value })
}

export const ruleFrom = (v: View, app: App, e: Event, d: Draft, id: string): Rule => ({ id, app, event: e.id, ...fill(e, d), isOn: true, ...(e.pick === 'columns' && v.board ? { board: v.board.id } : {}) })

export const withNew = (mine: readonly Rule[], r: Rule): Rule[] => [...mine.filter(x => x.which !== REST), r, ...mine.filter(x => x.which === REST)]

export function suggestions(people: readonly Person[], typed: string, listed: readonly Choice[], most = 5): Person[] {
  const q = typed.trim().replace(/^@/, '').toLowerCase()
  if (!q) return []
  const had = new Set(listed.map(c => c.value.toLowerCase()))
  return people.filter(p => p.name.toLowerCase().includes(q) && !had.has(`@${p.name.toLowerCase()}`)).slice(0, most)
}
