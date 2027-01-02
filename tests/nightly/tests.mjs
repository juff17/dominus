import { AREAS } from '../../scripts/mutation/areas.ts'
import { FUZZERS } from '../fuzz/run.mjs'

/** @typedef {{ name: string, run: string[], minutes: number, casesRun?: string[] }} Nightly */

const MUTATION_MINUTES = { proposals: 300 }

/** @type {readonly Nightly[]} */
export const NIGHTLY = [
  { name: 'property', run: ['npm', 'run', 'property', '--', '--seed={seed}', '--times=400'], minutes: 45 },
  { name: 'model', run: ['npm', 'run', 'model', '--', '--seed={seed}', '--times=5'], minutes: 45 },
  { name: 'chaos', run: ['npm', 'run', 'chaos'], minutes: 30 },
  { name: 'soak-api', run: ['scripts/soak.sh', 'api', '10', '--load'], minutes: 120 },
  { name: 'fuzz-gaps', run: ['./test.sh', 'fuzz'], minutes: 20 },
  ...FUZZERS.map(f => {
    const fuzz = ['npm', 'run', 'fuzz', '--', f, '--seed={seed}']
    return { name: `fuzz-${f}`, run: [...fuzz, '--seconds=600'], casesRun: [...fuzz, '--cases={cases}'], minutes: 60 }
  }),
  ...AREAS.map(({ name }) => ({ name: `mutation-${name}`, run: ['npm', 'run', 'mutation', '--', name], minutes: MUTATION_MINUTES[name] ?? 90 })),
]

/** @param {string} asked @param {readonly Nightly[]} [all] */
export function pick(asked, all = NIGHTLY) {
  const names = asked.split(/[\s,]+/).filter(Boolean)
  const unknown = names.filter(n => !all.some(t => t.name === n))
  if (unknown.length) throw new Error(`No nightly test is called ${unknown.join(' or ')}. Pick from: ${all.map(t => t.name).join(', ')}`)
  return names.length ? all.filter(t => names.includes(t.name)) : [...all]
}

/** @param {Nightly} t @param {{ seed: number, cases?: string }} o */
export function commandOf(t, { seed, cases }) {
  if (cases && !/^[1-9]\d{0,8}$/.test(cases)) throw new Error(`${cases} is not a number of cases`)
  const run = cases && t.casesRun ? t.casesRun : t.run
  return run.map(w => w.replace('{seed}', String(seed)).replace('{cases}', cases ?? ''))
}
