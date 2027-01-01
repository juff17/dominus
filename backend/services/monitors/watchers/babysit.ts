import { readFileSync } from 'node:fs'

import { writeAtomic } from '../../../core/json.ts'
import { withLockSync } from '../../../core/lock.ts'
import { logger, warnOnce } from '../../../core/log.ts'
import type { Forge } from './forge.ts'
import { ShapeError, isDict } from '../../../agents/watching/reply.ts'
import { stampSession } from '../../../agents/watching/shared.ts'

export { prBase } from '../../../agents/watching/shared.ts'

const LOG = logger('approval')

export const prKey = (forge: Pick<Forge, 'host' | 'project'>, n: number): string => `${forge.host}/${forge.project}#${n}`

export const pipelineKey = (forge: Pick<Forge, 'host' | 'project'>, id: unknown): string => `${forge.host}/${forge.project}/pipelines/${String(id)}`

const NOTE_KEYS = ['lease_sha', 'worktree', 'clone', 'branch', 'remote', 'base', 'base_remote', 'cleanup', 'follows', 'options'] as const
export type Notes = Record<string, string>

export const notesPath = (base: string, session: string): string => `${base}.${session}.notes.json`

export function loadNotes(path: string): Notes {
  let data: unknown
  try {
    data = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    warnOnce(LOG, 'monitor notes unreadable, so it starts without them', err, { path })
    return {}
  }
  if (!isDict(data)) throw new ShapeError(`${path} doesn't hold an object`)
  return Object.fromEntries(Object.entries(data).filter(([k, v]) => (NOTE_KEYS as readonly string[]).includes(k) && typeof v === 'string')) as Notes
}

const partition = (s: string): [string, boolean, string] => {
  const at = s.indexOf('=')
  return at < 0 ? [s, false, ''] : [s.slice(0, at), true, s.slice(at + 1)]
}

export class NotesError extends Error {}

export function setNotes(path: string, pairs: readonly string[]): Notes {
  for (const pair of pairs) {
    const [key, sep] = partition(pair)
    if (!sep || !(NOTE_KEYS as readonly string[]).includes(key)) throw new NotesError(`--set takes KEY=VALUE with KEY one of ${NOTE_KEYS.join(', ')}: ${JSON.stringify(pair)}`)
  }
  return withLockSync(`${path}.lock`, { staleMs: 5000, log: LOG }, () => {
    const notes = loadNotes(path)
    for (const pair of pairs) {
      const [key, , value] = partition(pair)
      if (value) notes[key] = value
      else delete notes[key]
    }
    writeAtomic(path, JSON.stringify(stampSession(notes)))
    return notes
  })
}

export const showNotes = (notes: Notes): string =>
  NOTE_KEYS.filter(k => k in notes)
    .map(k => `${k} ${notes[k]}`)
    .join(', ')
