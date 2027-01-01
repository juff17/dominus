import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { logger, warnOnce } from '../core/log.ts'
import { isDir } from '../core/repos.ts'

const log = logger('checkout')

const gitPointer = (dotGit: string): string | undefined => {
  try {
    return /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
  } catch (err) {
    warnOnce(log, 'git pointer unreadable', err, { path: dotGit })
    return undefined
  }
}

const commonDirOf = (gitDir: string): string => {
  try {
    return resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
  } catch (err) {
    warnOnce(log, 'git common folder unreadable', err, { path: gitDir })
    return gitDir
  }
}

export function gitFoldersOf(cwd: string): { dir: string; common: string } | null {
  for (let d = resolve(cwd); d !== dirname(d); d = dirname(d)) {
    const dotGit = join(d, '.git')
    if (isDir(dotGit)) return { dir: dotGit, common: dotGit }
    const pointer = gitPointer(dotGit)
    if (!pointer) continue
    const dir = resolve(d, pointer)
    return { dir, common: commonDirOf(dir) }
  }
  return null
}

export function mainCheckoutOf(cwd: string): string | null {
  const at = gitFoldersOf(cwd)
  return at && basename(at.common) === '.git' ? dirname(at.common) : null
}
