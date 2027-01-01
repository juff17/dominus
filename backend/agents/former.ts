import { isRecord, rec, str } from '../core/json.ts'
import { type Logger, warnOnce } from '../core/log.ts'
import { readStateFile, writeStateFile } from '../core/state-file.ts'

const GONE_MS = 60_000
const MOST_FORMER = 50

type Followed = { id: string; former: string[] }
export type Sighting = { key: string; id: string }

export type FormerSessions = (seen: readonly Sighting[], at: number, isWhole: boolean) => ReadonlyMap<string, readonly string[]>

const parse = (v: unknown): Map<string, Followed> =>
  new Map(
    Object.entries(rec(rec(v).agents)).flatMap(([key, e]) => {
      if (!isRecord(e) || !str(e.id)) return []
      return [[key, { id: str(e.id), former: Array.isArray(e.former) ? e.former.filter((x): x is string => typeof x === 'string') : [] }] as const]
    }),
  )

export function formerSessions(file: string, log: Logger): FormerSessions {
  let agents: Map<string, Followed> | null = null
  const goneSince = new Map<string, number>()

  function save(now: ReadonlyMap<string, Followed>): void {
    try {
      writeStateFile(file, { agents: Object.fromEntries(now) })
    } catch (err) {
      warnOnce(log, 'former sessions not written', err, { path: file })
    }
  }

  return (seen, at, isWhole) => {
    agents ??= readStateFile({ file, parse, log, unreadable: 'former sessions unreadable' })
    const here = Map.groupBy(seen, s => s.key)
    let isChanged = false
    const all = agents
    const leave = (id: string, owner: string): void => {
      for (const [key, e] of all) {
        if (key === owner || !e.former.includes(id)) continue
        all.set(key, { ...e, former: e.former.filter(x => x !== id) })
        isChanged = true
      }
    }
    for (const [key, sightings] of here) {
      goneSince.delete(key)
      const had = agents.get(key)
      const id = sightings[0]?.id
      if (!id || (had && sightings.some(s => s.id === had.id))) continue
      agents.set(key, { id, former: had ? [...had.former.filter(x => x !== id), had.id].slice(-MOST_FORMER) : [] })
      if (had) leave(had.id, key)
      isChanged = true
    }
    for (const s of seen) leave(s.id, s.key)
    for (const key of agents.keys()) {
      if (here.has(key)) continue
      const since = goneSince.get(key) ?? at
      goneSince.set(key, since)
      if (!isWhole || at - since < GONE_MS) continue
      agents.delete(key)
      goneSince.delete(key)
      isChanged = true
    }
    if (isChanged) save(agents)
    return new Map([...here.keys()].map(key => [key, all.get(key)?.former ?? []]))
  }
}
