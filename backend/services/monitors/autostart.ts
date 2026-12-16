import { ANYONE, ME, type Rule, appOf, live, personOf, sameLogin } from '../../settings/automations.ts'
import type { ForgeId } from '../../core/forge.ts'
import type { Pr } from './forge.ts'

const DAY_MS = 24 * 3600 * 1000

const isBy = (pr: Pick<Pr, 'author' | 'mine'>, r: Rule): boolean => r.which === ANYONE || (r.which === ME ? pr.mine : sameLogin(personOf(r.which), pr.author))

export function isDue(pr: Pick<Pr, 'forge' | 'author' | 'mine' | 'createdAt'>, rules: readonly Rule[], act: 'monitor' | 'review', now: number): boolean {
  return pr.createdAt > 0 && live(rules, appOf(pr.forge), 'opened').some(r => r.act === act && isBy(pr, r) && now - pr.createdAt < Number(r.opt) * DAY_MS)
}

export function openers(rules: readonly Rule[], forge: ForgeId): { authors: string[]; isAnyone: boolean } {
  const mine = live(rules, appOf(forge), 'opened')
  return { authors: [...new Set(mine.map(r => personOf(r.which)).filter(Boolean))], isAnyone: mine.some(r => r.which === ANYONE) }
}
