import { type Dirent, existsSync, opendirSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { errorMessage, logger } from './log.ts'

const log = logger('folders')

type Folder = { name: string; isRepoRoot: boolean; hasFolders: boolean }
type File = { name: string }
export type FileKind = 'any' | 'exec'
type Inside = { exists: boolean; isReadable: boolean; folders: Folder[]; files?: File[] }

function isFolder(dir: string, e: Dirent): boolean {
  if (!e.isSymbolicLink()) return e.isDirectory()
  try {
    return statSync(join(dir, e.name), { throwIfNoEntry: false })?.isDirectory() ?? false
  } catch (err) {
    log.debug('link not followed', { path: join(dir, e.name), err: errorMessage(err) })
    return false
  }
}

function fileMode(dir: string, e: Dirent): number | null {
  try {
    const st = statSync(join(dir, e.name), { throwIfNoEntry: false })
    return st?.isFile() ? st.mode : null
  } catch (err) {
    log.debug('file not read', { path: join(dir, e.name), err: errorMessage(err) })
    return null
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

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true })

export function foldersIn(dir: string, files?: FileKind): Inside {
  const none = { exists: false, isReadable: false, folders: [], ...(files ? { files: [] } : {}) }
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
    .sort(byName)
  if (!files) return { exists: true, isReadable: true, folders }
  const shown = entries
    .filter(e => e.isFile() || e.isSymbolicLink())
    .filter(e => {
      const mode = fileMode(dir, e)
      return mode !== null && (files === 'any' || (mode & 0o111) !== 0)
    })
    .map(({ name }) => ({ name }))
    .sort(byName)
  return { exists: true, isReadable: true, folders, files: shown }
}
