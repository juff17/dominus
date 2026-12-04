// What a file or a folder of files is now, as cheaply as asking stat: the
// snapshot versions each resource clients fetch with these (daemon/
// context.ts resource()), once a second, so a version never reads a file's
// contents. Every writer here either renames a new file into place or
// rewrites one, which moves its inode, its size or its mtime.

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { errCode } from './log.ts'

// '' for no file yet.
export function fileVersion(path: string): string {
  try {
    const s = statSync(path)
    return `${s.ino}:${s.size}:${s.mtimeMs}`
  } catch (err) {
    if (errCode(err) === 'ENOENT') return ''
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
