import * as fc from 'fast-check'
import { test } from 'node:test'

const FIXED_SEED = 20261227
const RUNS = 100

function setting(name: string, start: number): number {
  const text = process.env[name]
  if (!text) return start
  const value = Number(text)
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number above 0, not ${text}`)
  return value
}

const times = setting('DOMINUS_PROPERTY_TIMES', 1)

export const runs = (n: number): { numRuns: number } => ({ numRuns: n * times })

fc.configureGlobal({ seed: setting('DOMINUS_PROPERTY_SEED', FIXED_SEED), ...runs(RUNS), defaultSizeToMaxWhenMaxSpecified: true })

export function holds<Ts>(rule: string, property: Parameters<typeof fc.assert<Ts>>[0], params: { numRuns?: number } = {}): void {
  test(rule, () => fc.assert(property, params))
}

export { fc }
