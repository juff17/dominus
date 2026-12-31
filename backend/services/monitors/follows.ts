import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { errCode, logger, warnOnce } from '../../core/log.ts'
import { babysitNotes } from '../merge-cleanup.ts'
import { type Notes, loadNotes } from '../watchers/babysit.ts'
import { cacheBase } from '../../agents/watching/shared.ts'
import { parsePrUrl } from '../../core/pr-url.ts'

const KEEP_MS = 24 * 3600_000
const log = logger('monitors')

function notesAt(path: string): Notes {
  try {
    return loadNotes(path)
  } catch (err) {
    warnOnce(log, 'babysit notes unreadable', err, { path })
    return {}
  }
}

export function followedShas(now: number, dir = cacheBase('pr-babysit', '')): Set<string> {
  let names: string[] = []
  try {
    names = readdirSync(dir).filter(f => f.endsWith('.notes.json'))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'babysit notes unreadable', err, { path: dir })
  }
  const recent = names.map(f => join(dir, f)).filter(path => now - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < KEEP_MS)
  return new Set(recent.map(path => notesAt(path).follows).filter(Boolean))
}

export function savedBase(url: string): string {
  const pr = parsePrUrl(url)
  return pr ? (babysitNotes(pr).map(path => notesAt(path).base).find(Boolean) ?? '') : ''
}
