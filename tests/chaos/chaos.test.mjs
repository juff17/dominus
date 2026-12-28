import { describe, test } from 'node:test'
import { CASES, proveCase, runCase } from './cases.mjs'

const AT_ONCE = 6
const only = process.env.DOMINUS_CHAOS_CASE
const picked = CASES.filter(c => !only || c.name === only).sort((a, b) => Number(b.isSlow ?? false) - Number(a.isSlow ?? false))

describe('chaos', { concurrency: AT_ONCE }, () => {
  for (const c of picked) {
    test(`${c.name}: ${c.says}`, () => runCase(c))
    for (const [i, gap] of c.gaps.entries()) test(`${c.name} fails without its recovery code in ${gap.file}${c.gaps.length > 1 ? `, ${i + 1} of ${c.gaps.length}` : ''}`, () => proveCase(c, gap))
  }
})
