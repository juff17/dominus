import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type Counts, formatBaseline } from './ratchets.ts'

export type Result = { isOk: boolean; lines: string[]; lowered?: [string, Counts] }

export const toLower = (results: readonly Result[]): Map<string, Counts> => new Map(results.every(r => r.isOk) ? results.flatMap(r => (r.lowered ? [r.lowered] : [])) : [])

export function lower(root: string, baselines: ReadonlyMap<string, Counts>): void {
  if (baselines.size === 0) return
  for (const [path, counts] of baselines) writeFileSync(join(root, path), formatBaseline(counts))
  execFileSync('git', ['add', '--', ...baselines.keys()], { cwd: root, timeout: 60_000 })
}
