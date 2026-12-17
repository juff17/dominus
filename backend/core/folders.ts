import { type Dirent, existsSync, opendirSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { errorMessage, logger } from './log.ts'

const log = logger('folders')

type Folder = { name: string; isRepoRoot: boolean; hasFolders: boolean }
type Inside = { exists: boolean; isReadable: boolean; folders: Folder[] }

function isFolder(dir: string, e: Dirent): boolean {
  if (!e.isSymbolicLink()) return e.isDirectory()
  try {
    return statSync(join(dir, e.name), { throwIfNoEntry: false })?.isDirectory() ?? false
  } catch (err) {
    log.debug('link not followed', { path: join(dir, e.name), err: errorMessage(err) })
    return false
  }
}

function holdsFolder(dir: string): boolean {
  try {
    const all = opendirSync(dir)
    try {
      for (let e = all.readSync(); e; e = all.readSync()) if (!e.name.startsWith('.') && isFolder(dir, e)) return true
      return false
    } finally {
      all.closeSync()
    }
  } catch (e) {
    log.debug('folder not read', { path: dir, err: errorMessage(e) })
    return false
  }
}

export function foldersIn(dir: string): Inside {
  const none = { exists: false, isReadable: false, folders: [] }
  if (!isAbsolute(dir)) return none
  let entries: Dirent[]
  try {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return none
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (e) {
    log.warn('folder not listed', { path: dir, err: errorMessage(e) })
    return { ...none, exists: true }
  }
  const folders = entries
    .filter(e => isFolder(dir, e))
    .map(({ name }) => ({ name, isRepoRoot: existsSync(join(dir, name, '.git')), hasFolders: holdsFolder(join(dir, name)) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }))
  return { exists: true, isReadable: true, folders }
}
