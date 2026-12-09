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

export function filesVersion(dir: string, keep: (name: string) => boolean = () => true): string[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return []
    throw err
  }
  return names
    .filter(keep)
    .sort()
    .map(name => `${name}@${fileVersion(join(dir, name))}`)
}
