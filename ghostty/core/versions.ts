// What a file or a folder of files is now, as cheaply as asking stat: the
// snapshot versions each resource clients fetch with these (daemon/
// context.ts resource()), once a second, so a version never reads a file's
// contents. Every writer here either renames a new file into place or
// rewrites one, which moves its inode, its size or its mtime.

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { errCode } from './log.ts'

// Entries stat can't read: one a link loops back to itself, leads through
// a file, or can't be looked into. Some folders here are a sandboxed
// agent's to write, and one such entry mustn't stop a whole resource's
// version from moving.
const UNREADABLE = new Set(['ELOOP', 'ENOTDIR', 'EACCES', 'ENAMETOOLONG'])

// '' for no file yet; `!<code>` for an entry stat can't read.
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

// Each file `keep` names in `dir`, with its version; none for no folder yet.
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
