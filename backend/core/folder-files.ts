import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { errCode, logger, warnOnce } from './log.ts'
import { fileVersion } from './versions.ts'

const log = logger('watch')
const SETTLED_MS = 100
const LOOK_ALL_MS = 10_000

export type FolderFiles = { look: (mayChange: Iterable<string>) => ReadonlyMap<string, string>; changes: () => number }

export function folderFiles(dir: string, keep: (name: string) => boolean, now: () => number = Date.now): FolderFiles {
  let files = new Map<string, string>()
  let stamp = ''
  let lookedAt = Number.NEGATIVE_INFINITY
  let changes = 0

  function stampNow(): string {
    const s = statSync(dir, { throwIfNoEntry: false })
    return s && now() - s.ctimeMs >= SETTLED_MS ? `${s.ino}:${s.ctimeMs}` : ''
  }

  function versionOf(name: string): string {
    const path = join(dir, name)
    try {
      return fileVersion(path)
    } catch (err) {
      warnOnce(log, 'file version unreadable', err, { path })
      return `!${errCode(err)}`
    }
  }

  function names(): string[] {
    try {
      return readdirSync(dir).filter(keep).sort()
    } catch (err) {
      if (errCode(err) === 'ENOENT') return []
      throw err
    }
  }

  function lookAgain(mayChange: Iterable<string>): void {
    for (const name of mayChange) {
      const was = files.get(name)
      if (was === undefined) continue
      const version = versionOf(name)
      if (version === was) continue
      if (version) files.set(name, version)
      else files.delete(name)
      changes++
    }
  }

  function lookAtAll(): void {
    const all = new Map(names().flatMap(name => {
      const version = versionOf(name)
      return version ? [[name, version] as const] : []
    }))
    if (all.size !== files.size || [...all].some(([name, version]) => files.get(name) !== version)) changes++
    files = all
  }

  return {
    look: mayChange => {
      const at = now()
      const found = stampNow()
      if (found && found === stamp && Math.abs(at - lookedAt) < LOOK_ALL_MS) lookAgain(mayChange)
      else {
        lookAtAll()
        stamp = found
        lookedAt = at
      }
      return files
    },
    changes: () => changes,
  }
}
