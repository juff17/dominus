export const App = { Jira: 'jira', Github: 'github', Gitlab: 'gitlab', Sessions: 'sessions' } as const
export type App = (typeof App)[keyof typeof App]
export const ForgeApp = { Github: 'github', Gitlab: 'gitlab' } as const
export type ForgeApp = (typeof ForgeApp)[keyof typeof ForgeApp]
const Gate = { Ask: 'ask', Agent: 'agent', Auto: 'auto' } as const
type Gate = (typeof Gate)[keyof typeof Gate]
export const Answer = { Off: 'off', On: 'on', ...Gate } as const
export type Answer = (typeof Answer)[keyof typeof Answer]
export type Rule = { id: string; app: App; event: string; which: string; act: string; opt?: string; scope?: string; env?: string; gate?: Gate; isOn: boolean; board?: string }
type Choice = { value: string; label: string }
const FieldOf = { Act: 'act', Opt: 'opt', Scope: 'scope', Env: 'env' } as const
type FieldOf = (typeof FieldOf)[keyof typeof FieldOf]
export type Field = { id: string; name: string; of: FieldOf; start: string; options: Choice[] }
export const Picks = { Fixed: 'fixed', People: 'people', Repos: 'repos', Columns: 'columns' } as const
export type Picks = (typeof Picks)[keyof typeof Picks]
export type Topic = {
  id: string
  event: string
  name: string
  about: string
  pick: Picks
  which: string
  act: string
  off: string | null
  first: Choice | null
  last: { value: string; alone: string; others: string } | null
  fields: Field[]
  answers: { value: Exclude<Answer, 'on'>; label: string; about: string }[]
}
type Person = { name: string; isBot: boolean }
export type AppView = { id: App; name: string; where: string[]; groups: { name: string; topics: Topic[] }[] }
export type View = {
  apps: AppView[]
  rules: Rule[]
  savedAt: number
  board: { id: string; name: string; columns: { id: string; name: string }[] } | null
  people: Record<ForgeApp, Person[]>
  repos: Record<ForgeApp, string[]>
}
export type Row = { which: string; name: string; rule: Rule | null; answer: Answer; values: string[]; isAdded: boolean }
export type Change = { answer: Answer } | { field: Field; value: string }
type Summary = { answer: Answer; label: string; more: number }

export const newer = (read: View, put: View | null): View => (put && put.savedAt > read.savedAt ? put : read)
export const isForge = (app: App): app is ForgeApp => app === App.Github || app === App.Gitlab

const eventRules = (v: View, app: App, event: string): Rule[] => v.rules.filter(r => r.app === app && r.event === event && (event !== 'column' || r.board === v.board?.id))

function topicRules(v: View, app: App, o: Topic): Rule[] {
  const all = eventRules(v, app, o.event)
  return o.off !== null || o.last?.value === 'rest' ? all : all.filter(r => r.act === o.act && (!o.which || r.which === o.which))
}

const answerOf = (o: Topic, r: Rule | null): Answer => (!r?.isOn || r.act === o.off ? Answer.Off : (r.gate ?? Answer.On))

function fieldValue(f: Field, r: Rule | null): string {
  const now = r?.[f.of]
  return now !== undefined && f.options.some(x => x.value === now) ? now : f.start
}

function repoName(repo: string, all: readonly string[]): string {
  const hosts = new Set([...all, repo].map(r => r.split('/')[0]))
  return hosts.size > 1 ? repo : repo.split('/').slice(1).join('/')
}

function rowName(v: View, app: App, o: Topic, which: string): string {
  if (o.pick === Picks.People) return which.replace(/^@/, '')
  if (o.pick === Picks.Repos) return repoName(which, isForge(app) ? v.repos[app] : [])
  return `A column no longer on the board (${which})`
}

export function rowsOf(v: View, app: App, o: Topic): Row[] {
  const mine = topicRules(v, app, o)
  const row = (which: string, name: string, isAdded = false): Row => {
    const rule = mine.find(r => r.which === which) ?? null
    return { which, name, rule, answer: answerOf(o, rule), values: o.fields.map(f => fieldValue(f, rule)), isAdded }
  }
  if (o.pick === Picks.Fixed) return [row(o.which, '')]
  const listed = o.pick === Picks.Columns ? (v.board?.columns ?? []) : [o.first, o.last].flatMap(x => (x ? [{ id: x.value, name: '' }] : []))
  const added = mine.filter(r => !listed.some(x => x.id === r.which)).map(r => row(r.which, rowName(v, app, o, r.which), true))
  if (o.pick === Picks.Columns) return [...listed.map(c => row(c.id, c.name)), ...added]
  const first = o.first ? [row(o.first.value, o.first.label)] : []
  const last = o.last ? [row(o.last.value, added.length ? o.last.others : o.last.alone)] : []
  return [...first, ...added, ...last]
}

function edited(o: Topic, r: Rule, change: Change): Rule {
  if ('field' in change && change.field.of === 'env' && !change.value) {
    const { env: _env, ...rest } = r
    return rest
  }
  if ('field' in change) return { ...r, [change.field.of]: change.value }
  if (change.answer === Answer.Off) {
    if (o.off === null) return { ...r, isOn: false }
    const { gate: _gate, ...rest } = r
    return { ...rest, act: o.off }
  }
  const act = r.act === o.off ? o.act : r.act
  return { ...r, act, isOn: true, ...(change.answer === Answer.On ? {} : { gate: change.answer }) }
}

function blank(v: View, app: App, o: Topic, which: string, id: string): Rule {
  const opt = o.fields.find(f => f.of === FieldOf.Opt)?.start
  const scope = o.fields.find(f => f.of === FieldOf.Scope)?.start
  const gate = o.answers.find(a => a.value !== Answer.Off)?.value as Gate | undefined
  return { id, app, event: o.event, which, act: o.act, ...(opt ? { opt } : {}), ...(scope ? { scope } : {}), ...(gate ? { gate } : {}), isOn: true, ...(o.pick === Picks.Columns && v.board ? { board: v.board.id } : {}) }
}

function withRule(v: View, app: App, o: Topic, r: Rule): Rule[] {
  const all = eventRules(v, app, o.event)
  if (all.some(x => x.id === r.id)) return all.map(x => (x.id === r.id ? r : x))
  const isLast = (x: Rule): boolean => x.which === o.last?.value
  return isLast(r) ? [...all, r] : [...all.filter(x => !isLast(x)), r, ...all.filter(isLast)]
}

export const changedRules = (v: View, app: App, o: Topic, row: Row, change: Change, id: string): Rule[] => withRule(v, app, o, edited(o, row.rule ?? blank(v, app, o, row.which, id), change))

export function addedRules(v: View, app: App, o: Topic, which: string, id: string): Rule[] {
  const last = o.answers.length ? topicRules(v, app, o).find(r => r.which === o.last?.value) : undefined
  return withRule(v, app, o, last ? { ...last, id, which } : blank(v, app, o, which, id))
}

export const withoutRow = (v: View, app: App, o: Topic, row: Row): Rule[] => eventRules(v, app, o.event).filter(r => r.id !== row.rule?.id)

export const isListed = (rows: readonly Row[], which: string): boolean => rows.some(r => r.which.toLowerCase() === which.toLowerCase())

export const answerLabel = (o: Topic, a: Answer): string => o.answers.find(x => x.value === a)?.label ?? (a === Answer.Off ? 'Off' : 'On')

export function summaryOf(o: Topic, rows: readonly Row[]): Summary {
  const on = rows.filter(r => r.answer !== Answer.Off)
  const last = rows.at(-1)
  const answer = (o.answers.length && last?.answer !== Answer.Off ? last?.answer : on[0]?.answer) ?? Answer.Off
  const more = answer === Answer.Off ? 0 : (o.answers.length ? rows.length : on.length) - 1
  return { answer, label: answerLabel(o, answer), more }
}

export const onCount = (v: View, app: AppView): number => app.groups.flatMap(g => g.topics).filter(o => rowsOf(v, app.id, o).some(r => r.answer !== Answer.Off)).length

export function matches(v: View, app: ForgeApp, o: Topic, rows: readonly Row[], typed: string, most = 6): { which: string; name: string; note: string }[] {
  const q = typed.trim().replace(/^@/, '').toLowerCase()
  const all = o.pick === Picks.People ? v.people[app].map(p => ({ which: `@${p.name}`, name: p.name, note: p.isBot ? 'Bot' : '' })) : v.repos[app].map(r => ({ which: r, name: repoName(r, v.repos[app]), note: '' }))
  return all.filter(x => x.name.toLowerCase().includes(q) && !isListed(rows, x.which)).slice(0, most)
}
