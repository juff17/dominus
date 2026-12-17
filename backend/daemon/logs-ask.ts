import { LEVELS, type Level, type LogLine, type Query, QueryError, parseQuery } from '../core/logline.ts'
import { type Place, PlaceError, envOf, parsePlace, placeText } from '../services/logs/place.ts'
import { readWhen } from '../services/logs/say.ts'
import { type Found, type SearchAsk, groupLines } from '../services/logs/search.ts'
import { LogProblem } from '../services/logs/world.ts'
import { Problem, invalid } from './http.ts'

const LIMIT_MOST = 5000
const QUERY_MOST = 500

export function placeOf(text: string, field = 'place'): Place {
  try {
    return parsePlace(text)
  } catch (err) {
    if (err instanceof PlaceError) throw invalid(field, err.message)
    throw err
  }
}

export function queryOf(text: string, field = 'q'): Query {
  if (text.length > QUERY_MOST) throw invalid(field, `A filter is at most ${QUERY_MOST} characters`)
  try {
    return parseQuery(text)
  } catch (err) {
    if (err instanceof QueryError) throw invalid(field, err.message)
    throw err
  }
}

const isLevel = (s: string): s is Level => (LEVELS as readonly string[]).includes(s)

export function levelsOf(q: URLSearchParams): Level[] | null {
  const worst = q.get('level')
  if (worst) {
    if (!isLevel(worst)) throw invalid('level', `level is one of ${LEVELS.join(', ')}`)
    return LEVELS.slice(0, LEVELS.indexOf(worst) + 1)
  }
  const list = q.get('levels')
  if (list === null) return null
  const levels = list.split(',').filter(Boolean)
  if (!levels.every(isLevel)) throw invalid('levels', `levels are ${LEVELS.join(', ')}`)
  return levels
}

export function whenOf(q: URLSearchParams, field: string): number | null {
  const text = q.get(field)
  if (!text) return null
  const at = readWhen(text)
  if (at === null) throw invalid(field, `${field} is a time such as 14:40, 2026-12-16T14:40:00Z, or 15m for 15 minutes ago`)
  return at
}

export function limitOf(q: URLSearchParams, field: string, dflt: number, most = LIMIT_MOST): number {
  const text = q.get(field)
  if (text === null) return dflt
  const n = Number(text)
  if (!Number.isInteger(n) || n < 1 || n > most) throw invalid(field, `${field} is 1 to ${most}`)
  return n
}

export async function reading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof PlaceError) throw invalid('place', err.message)
    if (err instanceof LogProblem) throw new Problem(409, 'not-readable', err.message)
    throw err
  }
}

export type Merged = Omit<Found, 'place' | 'isOut'> & { places: string[]; problems: { place: string; problem: string }[] }

export async function searchAll(places: readonly Place[], one: (p: Place) => Promise<Found>, limit: number): Promise<Merged> {
  const problems: Merged['problems'] = []
  const got = await Promise.all(
    places.map(async p => {
      try {
        return await one(p)
      } catch (err) {
        if (!(err instanceof LogProblem || err instanceof PlaceError)) throw err
        if (places.length === 1) throw err
        problems.push({ place: placeText(p.path), problem: err.message })
        return null
      }
    }),
  )
  const found = got.filter(x => x !== null)
  const lines = found.flatMap(f => f.lines).sort((a, b) => a.at - b.at)
  const reaches = found.flatMap(f => (f.reach === null ? [] : [f.reach]))
  return {
    places: places.map(p => placeText(p.path)),
    problems,
    total: found.reduce((n, f) => n + f.total, 0),
    groups: found.length === 1 ? (found[0]?.groups ?? []) : found.flatMap(f => f.groups).sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || b.count - a.count).slice(0, 12),
    lines: lines.slice(-limit),
    reach: reaches.length ? Math.max(...reaches) : null,
    searched: { n: found.reduce((n, f) => n + f.searched.n, 0), of: found.reduce((n, f) => n + f.searched.of, 0) },
    isCut: found.some(f => f.isCut),
    why: found.flatMap(f => f.why ?? []).join('. ') || null,
  }
}

const NEAR_MS = 2 * 60_000
export function aroundAsk(line: LogLine, query: Query, levels: SearchAsk['levels']): SearchAsk {
  return { query, levels, from: line.at - NEAR_MS, to: line.at + NEAR_MS, previous: false, limit: Number.MAX_SAFE_INTEGER }
}
export function nearest(found: Merged, line: LogLine, limit: number): Merged {
  const at = found.lines.findIndex(l => l.ref === line.ref)
  const middle = at >= 0 ? at : found.lines.findIndex(l => l.at >= line.at)
  const from = Math.max(0, Math.min((middle < 0 ? found.lines.length : middle) - Math.floor(limit / 2), found.lines.length - limit))
  const lines = found.lines.slice(from, from + limit)
  return { ...found, lines, groups: groupLines(lines) }
}

export const podPlace = (line: LogLine): Place => {
  const p = parsePlace(line.place)
  return { ...p, path: p.path.slice(0, 4) }
}
export { envOf }
