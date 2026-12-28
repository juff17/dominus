import { describe, test } from 'node:test'
import { CASES, runCase } from '../chaos/cases.mjs'

describe('chaos', { concurrency: 4 }, () => {
  for (const c of CASES) if (!c.isSlow) test(`${c.name}: ${c.says}`, () => runCase(c))
})
