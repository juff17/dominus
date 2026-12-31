import { join } from 'node:path'
import { file } from '../../core/contract.ts'
import { text } from '../../core/coerce.ts'
import { isRecord, str } from '../../core/json.ts'
import { logger, warnOnce } from '../../core/log.ts'
import { jsonNames, stateFolder } from '../../core/state-file.ts'
import { load as settings } from '../../settings/settings.ts'

const log = logger('notes')
const notesDir = (): string => file('notes')

export type Note = { file: string; title: string; message: string; detail?: string; url?: string; session: string; pane: string; tmux?: string; at: number }

export const TITLE_MOST = 120
export const MESSAGE_MOST = 500
export const DETAIL_MOST = 500
export const URL_MOST = 2000

export type NoteFor = { session: string; pane: string; pid: number; tmux?: string }
export type NoteMore = { detail?: string; url?: string; isKept?: boolean; id?: string }
const KEPT_MS = 7 * 24 * 3600_000

export const isWebUrl = (s: string): boolean => /^https?:\/\/[^\s]+$/i.test(s)

export const oneLine = (s: string): string => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()

export const NOTE_ID = /^\d{16,20}-\d+$/
export const noteId = (pid: number, now = Date.now()): string => `${BigInt(now) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)}-${pid}`

const madeAt = (id: string): number => Number(BigInt(id.split('-')[0]) / 1_000_000n)

export function writeNote(title: string, message: string, to: NoteFor, more: NoteMore = {}, dir = notesDir(), now = more.id ? madeAt(more.id) : Date.now()): Note {
  const id = more.id ?? noteId(to.pid, now)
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
  stateFolder(dir).write(`${id}.json`, note)
  return { file: id, ...note }
}

export function editNote(id: string, title: string, message: string, detail = '', dir = notesDir(), now = Date.now()): boolean {
  const folder = stateFolder(dir)
  const r = folder.read(`${id}.json`)
  if (!r.found && !r.missing) warnOnce(log, 'note not changed', r.err, { path: join(dir, `${id}.json`) })
  if (!r.found || !isRecord(r.value)) return false
  const { detail: _, ...rest } = r.value
  const more = oneLine(detail).slice(0, DETAIL_MOST)
  folder.write(`${id}.json`, { ...rest, title: oneLine(title).slice(0, TITLE_MOST), message: oneLine(message).slice(0, MESSAGE_MOST), ...(more ? { detail: more } : {}), at: now })
  return true
}

export function readNotes(now = Date.now(), dir = notesDir()): Note[] {
  const folder = stateFolder(dir)
  const notes: Note[] = []
  const most = settings()['tray.noteMins'] * 60 * 1000
  for (const file of jsonNames(folder, err => warnOnce(log, 'notes folder unreadable', err, { path: dir }))) {
    const path = join(dir, file)
    const r = folder.read(file)
    if (!r.found) {
      if (!r.missing) warnOnce(log, 'note skipped', r.err, { path })
      continue
    }
    const n = r.value
    try {
      if (typeof n !== 'object' || n === null) throw new Error('not a note')
      const { title, message, detail, url, session, pane, tmux, at, isKept }: Partial<Record<keyof Note | 'isKept', unknown>> = n
      const when = Number(text(at)) || 0
      if (now - when > (isKept === true ? KEPT_MS : most)) folder.remove(file)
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
    if (!stateFolder(dir).remove(`${id}.json`)) log.debug('note already gone', { id })
  } catch (err) {
    warnOnce(log, 'note not removed', err, { id })
  }
}
