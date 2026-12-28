import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

type Range = { startOffset: number; endOffset: number; count: number }
type Report = { result: { url: string; functions: { ranges: Range[] }[] }[] }
export type Reached = ReadonlyMap<string, readonly (readonly Range[])[]>

export function reachedFrom(reports: readonly Report[], root: string): Reached {
  const base = `${pathToFileURL(root).href}/`
  const out = new Map<string, Range[][]>()
  for (const { url, functions } of reports.flatMap(r => r.result)) {
    if (!url.startsWith(base)) continue
    const file = url.slice(base.length)
    out.set(file, [...(out.get(file) ?? []), functions.flatMap(f => f.ranges)])
  }
  return out
}

export const reachedIn = (folder: string, root: string): Reached =>
  reachedFrom(readdirSync(folder).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(folder, name), 'utf8'))), root)

const countAt = (ranges: readonly Range[], at: number): number => {
  const around = ranges.filter(r => r.startOffset <= at && at < r.endOffset)
  return around.reduce((a, b) => (b.endOffset - b.startOffset <= a.endOffset - a.startOffset ? b : a), { startOffset: 0, endOffset: Number.MAX_SAFE_INTEGER, count: 0 }).count
}

export const reaches = (reached: Reached | undefined, file: string, at: number): boolean => (reached?.get(file) ?? []).some(ranges => countAt(ranges, at) > 0)
