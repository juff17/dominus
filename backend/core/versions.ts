import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { errCode } from './log.ts'

const UNREADABLE = new Set(['ELOOP', 'ENOTDIR', 'EACCES', 'ENAMETOOLONG'])

export function fileVersion(path: string): string {
  try {
    const s = statSync(path)
    return `${s.ino}:${s.size}:${s.mtimeMs}`
  } catch (err) {
    const code = errCode(err)
    if (code === 'ENOENT') return ''
    if (typeof code === 'string' && UNREADABLE.has(code)) return `!${code}`
    throw err
  }
}

export const filesVersion = (dir: string, keep?: (name: string) => boolean): string[] => [...versionsIn(dir, keep)].map(([name, version]) => `${name}@${version}`)

export function versionsIn(dir: string, keep: (name: string) => boolean = () => true): Map<string, string> {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return new Map()
    throw err
  }
  return new Map(
    names
      .filter(keep)
      .sort()
      .map(name => [name, fileVersion(join(dir, name))]),
  )
}
