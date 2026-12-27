import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** @type {{ file: string, from: string, to: string } | null} */
const gap = process.env.FUZZ_GAP ? JSON.parse(process.env.FUZZ_GAP) : null

/** @param {string} path @param {string} source */
export function withGap(path, source) {
  if (!gap || !path.endsWith(gap.file)) return source
  if (!source.includes(gap.from)) throw new Error(`${gap.file} has no ${gap.from} to take out`)
  return source.replace(gap.from, () => gap.to)
}

export const hasGap = path => gap !== null && path.endsWith(gap.file)

/** @param {string} path @param {string} dir */
export function script(path, dir) {
  if (!hasGap(path)) return path
  const copy = join(dir, basename(path))
  writeFileSync(copy, withGap(path, readFileSync(path, 'utf8')), { mode: 0o755 })
  return copy
}
