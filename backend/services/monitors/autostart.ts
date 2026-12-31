import { ANYONE, ME, type Rule, appOf, live, personOf, sameLogin } from '../../settings/automations.ts'
import type { ForgeId } from '../../core/forge.ts'
import type { Pr } from '../../clients/forge/prs.ts'

const DAY_MS = 24 * 3600 * 1000

function ruleFor(pr: Pick<Pr, 'forge' | 'author' | 'mine'>, rules: readonly Rule[], act: string): Rule | undefined {
  const mine = rules.filter(r => r.app === appOf(pr.forge) && r.event === 'opened' && r.act === act)
  return pr.mine ? mine.find(r => r.which === ME) : (mine.find(r => sameLogin(personOf(r.which), pr.author)) ?? mine.find(r => r.which === ANYONE))
}

export const DueAct = { Monitor: 'monitor', Review: 'review' } as const
export type DueAct = (typeof DueAct)[keyof typeof DueAct]
export function dueRule(pr: Pick<Pr, 'forge' | 'author' | 'mine' | 'createdAt'>, rules: readonly Rule[], act: DueAct, now: number): Rule | undefined {
  const r = ruleFor(pr, rules, act)
  return r?.isOn && pr.createdAt > 0 && now - pr.createdAt < Number(r.opt) * DAY_MS ? r : undefined
}

export const isDue = (pr: Pick<Pr, 'forge' | 'author' | 'mine' | 'createdAt'>, rules: readonly Rule[], act: DueAct, now: number): boolean => !!dueRule(pr, rules, act, now)

export function openers(rules: readonly Rule[], forge: ForgeId): { authors: string[]; isAnyone: boolean } {
  const mine = live(rules, appOf(forge), 'opened')
  return { authors: [...new Set(mine.map(r => personOf(r.which)).filter(Boolean))], isAnyone: mine.some(r => r.which === ANYONE) }
}
