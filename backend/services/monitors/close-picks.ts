import { ForgeId } from '../../core/forge.ts'
import { num, rec } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { readStateFile, updateStateFile } from '../../core/state-file.ts'
import { type Rule, appOf, find } from '../../settings/automations.ts'
import { PrState } from '../../clients/forge/pr-state.ts'

const MOST_PICKS = 1000

type Picked = { isOn: boolean; at: number }
export type ClosePicks = {
  of: (session: string, former?: readonly string[]) => boolean | undefined
  pick: (session: string, isOn: boolean) => void
}

const parse = (v: unknown): Map<string, Picked> =>
  new Map(
    Object.entries(rec(rec(v).sessions)).flatMap(([id, raw]): [string, Picked][] => {
      const { isOn, at } = rec(raw)
      return typeof isOn === 'boolean' ? [[id, { isOn, at: num(at) }]] : []
    }),
  )

export function closePicks(w: { file: string; log: Pick<Logger, 'warn'>; now: () => number }): ClosePicks {
  const file = { file: w.file, parse: (v: unknown) => rec(v), log: w.log, unreadable: 'close picks unreadable' }
  let picks = parse(readStateFile(file))
  return {
    of: (session, former = []) => picks.get([session, ...former.toReversed()].find(id => picks.has(id)) ?? '')?.isOn,
    pick: (session, isOn) => {
      const next = updateStateFile(file, onDisk => {
        const all = parse(onDisk).set(session, { isOn, at: w.now() })
        const newest = [...all].sort(([, a], [, b]) => b.at - a.at).slice(0, MOST_PICKS)
        return { v: 1, sessions: Object.fromEntries(newest) }
      })
      picks = parse(next)
    },
  }
}

export const FORGES: readonly ForgeId[] = [ForgeId.Gh, ForgeId.Gl]

export const closesByRule = (rules: readonly Rule[], forges: readonly ForgeId[]): boolean =>
  (forges.length ? forges : FORGES).some(f => find(rules, appOf(f), PrState.Merged, 'session') !== undefined)
