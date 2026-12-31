import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { file } from '../../core/contract.ts'
import { text } from '../../core/coerce.ts'
import { isRecord, readJsonFile, str, writeAtomic } from '../../core/json.ts'
import { logger, onceLogger, warnOnce } from '../../core/log.ts'
import { load as settings } from '../../settings/settings.ts'

const log = logger('notes')
const notesDir = (): string => file('notes')

export type Note = { file: string; title: string; message: string; detail?: string; url?: string; session: string; pane: string; tmux?: string; at: number }

export const TITLE_MOST = 120
export const MESSAGE_MOST = 500
export const DETAIL_MOST = 500
export const URL_MOST = 2000

export type NoteFor = { session: string; pane: string; pid: number; tmux?: string }
export type NoteMore = { detail?: string; url?: string; isKept?: boolean }
const KEPT_MS = 7 * 24 * 3600_000

export const isWebUrl = (s: string): boolean => /^https?:\/\/[^\s]+$/i.test(s)

export const oneLine = (s: string): string => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()

const noteId = (pid: number, now = Date.now()): string => `${BigInt(now) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)}-${pid}`

export function writeNote(title: string, message: string, to: NoteFor, more: NoteMore = {}, dir = notesDir(), now = Date.now()): Note {
  const id = noteId(to.pid, now)
  const detail = oneLine(more.detail ?? '').slice(0, DETAIL_MOST)
  const url = more.url !== undefined && isWebUrl(more.url) && more.url.length <= URL_MOST ? more.url : ''
  const note = {
    title: oneLine(title).slice(0, TITLE_MOST),
    message: oneLine(message).slice(0, MESSAGE_MOST),
    ...(detail ? { detail } : {}),
    ...(url ? { url } : {}),
    ...(more.isKept ? { isKept: true } : {}),
    at: now,
    session: to.session,
    pane: to.pane,
    ...(to.tmux === undefined ? {} : { tmux: to.tmux }),
  }
  writeAtomic(join(dir, `${id}.json`), JSON.stringify(note))
  return { file: id, ...note }
}

export function editNote(id: string, title: string, message: string, detail = '', dir = notesDir(), now = Date.now()): boolean {
  const path = join(dir, `${id}.json`)
  const had = readJsonFile(path, onceLogger(log), 'note not changed')
  if (!isRecord(had)) return false
  const { detail: _, ...rest } = had
  const more = oneLine(detail).slice(0, DETAIL_MOST)
  writeAtomic(path, JSON.stringify({ ...rest, title: oneLine(title).slice(0, TITLE_MOST), message: oneLine(message).slice(0, MESSAGE_MOST), ...(more ? { detail: more } : {}), at: now }))
  return true
}

export function readNotes(now = Date.now(), dir = notesDir()): Note[] {
  let files: string[] = []
  try {
    files = readdirSync(dir).filter(f => f.endsWith('.json'))
  } catch (err) {
    warnOnce(log, 'notes folder unreadable', err, { path: dir })
    return []
  }
  const notes: Note[] = []
  const most = settings()['tray.noteMins'] * 60 * 1000
  for (const file of files.sort()) {
    const path = join(dir, file)
    const n = readJsonFile(path, onceLogger(log), 'note skipped')
    if (n === undefined) continue
    try {
      if (typeof n !== 'object' || n === null) throw new Error('not a note')
      const { title, message, detail, url, session, pane, tmux, at, isKept }: Partial<Record<keyof Note | 'isKept', unknown>> = n
      const when = Number(text(at)) || 0
      if (now - when > (isKept === true ? KEPT_MS : most)) unlinkSync(path)
      else
        notes.push({
          file: file.replace(/\.json$/, ''),
          title: str(title),
          message: str(message),
          ...(typeof detail === 'string' && detail ? { detail } : {}),
          ...(typeof url === 'string' && isWebUrl(url) ? { url } : {}),
          session: str(session),
          pane: str(pane),
          ...(typeof tmux === 'string' ? { tmux } : {}),
          at: when,
        })
    } catch (err) {
      warnOnce(log, 'note skipped', err, { path })
    }
  }
  return notes
}

export const dropNote = (id: string, dir = notesDir()): void => {
  try {
    unlinkSync(join(dir, `${id}.json`))
  } catch (err) {
    warnOnce(log, 'note not removed', err, { id })
  }
}
