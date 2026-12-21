import { type App, type Rule, SEEDS, eventOf, ruleFor, rulesOf } from './automations.ts'

type Change = Partial<Pick<Rule, 'act' | 'gate' | 'isOn' | 'opt' | 'scope' | 'env'>>

export const aRule = (app: App, event: string, which: string, act: string, more: Change & { board?: string } = {}): Rule => {
  const e = eventOf(app, event)
  if (!e) throw new Error(`no event ${app}/${event}`)
  return ruleFor(e, { which, act, ...more })
}

export function rulesWith(changes: Record<string, Change> = {}, extra: readonly Rule[] = []): readonly Rule[] {
  for (const id of Object.keys(changes)) if (!SEEDS.some(r => r.id === id)) throw new Error(`no starting rule ${id}`)
  const all = [...extra, ...SEEDS.map(r => ({ ...r, ...changes[r.id] }))]
  const kept = rulesOf(all)
  if (kept.length !== all.length) throw new Error('a rule in the fixture is not valid')
  return kept
}
