import { closeSync, createReadStream, mkdirSync, openSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { HookedId } from '../../agents/coders/coder.ts'
import { wordsOf } from '../../core/find.ts'
import { isRecord, num } from '../../core/json.ts'
import { type Logger, errCode, warnOnce } from '../../core/log.ts'

const VERSION = 1
const CHUNK = 1 << 20
const BUSY_MS = 500
const BEFORE = 50
const AFTER = 130
const MOST_PLACES = 50
const SHORTEST = 2
const LINE_END = 10

export type Chat = { id: string; path: string; coder?: HookedId }
export type Found = { id: string; said: string }
type ChatIndexWorld = {
  file: string
  log: Logger
  saidOn: (line: string, chat: Chat) => string[]
}
export type ChatIndex = {
  sync: (chats: readonly Chat[]) => Promise<void>
  search: (q: string, limit: number) => Found[]
  close: () => void
}

type Kept = { n: number; path: string; inode: string; read: number }

const SCHEMA = `
  DROP TABLE IF EXISTS chats;
  DROP TABLE IF EXISTS said;
  CREATE TABLE chats (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, path TEXT NOT NULL, inode TEXT NOT NULL, read INTEGER NOT NULL);
  CREATE VIRTUAL TABLE said USING fts5(text, tokenize = 'unicode61');
  PRAGMA user_version = ${VERSION};
`

const DAMAGE: ReadonlySet<number> = new Set([11, 26])
const isDatabaseError = (err: unknown): boolean => errCode(err) === 'ERR_SQLITE_ERROR'
export const isDamaged = (err: unknown): boolean => isDatabaseError(err) && isRecord(err) && DAMAGE.has(num(err.errcode) & 0xff)

export function removeIndex(file: string): void {
  for (const end of ['', '-wal', '-shm']) rmSync(`${file}${end}`, { force: true })
}

function atOnce(db: DatabaseSync, work: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    work()
    db.exec('COMMIT')
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw err
  }
}

function open(file: string): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true })
  closeSync(openSync(file, 'a', 0o600))
  const db = new DatabaseSync(file)
  const isCurrent = () => db.prepare('PRAGMA user_version').get()?.user_version === VERSION
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`)
    if (!isCurrent())
      atOnce(db, () => {
        if (!isCurrent()) db.exec(SCHEMA)
      })
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

const searched = (q: string): string[] => wordsOf(q.replace(/\p{Cc}/gu, ' ')).filter(w => /[\p{L}\p{N}]/u.test(w))

const quoted = (s: string): string => `"${s.replaceAll('"', '""')}"*`

const wordStart = (word: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(word)}`, 'giu')

function placesOf(text: string, word: string): number[] {
  const out: number[] = []
  for (const m of text.matchAll(wordStart(word))) if (out.push(m.index) === MOST_PLACES) break
  return out
}

function passage(text: string, q: string): string {
  const words = searched(q)
  const phrase = placesOf(text, words.join(' '))[0]
  const around = (at: number): string => text.slice(Math.max(0, at - BEFORE), at + AFTER).toLowerCase()
  const held = (at: number): number => words.filter(w => around(at).includes(w)).length
  const longest = words.toSorted((a, b) => b.length - a.length)[0] ?? ''
  const at = phrase ?? placesOf(text, longest).toSorted((a, b) => held(b) - held(a))[0] ?? 0
  const start = at <= BEFORE ? 0 : text.slice(0, at - BEFORE).search(/\S*$/)
  const cut = text.slice(start, at + AFTER).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${cut}${at + AFTER < text.length ? '…' : ''}`
}

function matchOf(q: string): string | null {
  const words = searched(q)
  if (!words.some(w => w.length >= SHORTEST)) return null
  const every = words.map(quoted).join(' AND ')
  return words.length > 1 ? `${quoted(words.join(' '))} OR (${every})` : every
}

async function readFrom(w: ChatIndexWorld, chat: Chat, start: number, size: number): Promise<{ text: string; read: number }> {
  const said: string[] = []
  let rest: Buffer = Buffer.alloc(0)
  let read = start
  for await (const chunk of createReadStream(chat.path, { start, end: size - 1, highWaterMark: CHUNK })) {
    const data = Buffer.concat([rest, chunk as Buffer])
    const end = data.lastIndexOf(LINE_END)
    rest = data.subarray(end + 1)
    if (end < 0) continue
    read += end + 1
    for (const line of data.subarray(0, end).toString('utf8').split('\n')) if (line) said.push(...w.saidOn(line, chat))
  }
  return { text: said.join('\n'), read }
}

export function chatIndex(w: ChatIndexWorld): ChatIndex {
  const db = open(w.file)
  const keptOf = db.prepare('SELECT n, path, inode, read FROM chats WHERE id = ?')
  const textOf = db.prepare('SELECT text FROM said WHERE rowid = ?')
  const addChat = db.prepare('INSERT INTO chats (id, path, inode, read) VALUES (?, ?, ?, ?)')
  const setChat = db.prepare('UPDATE chats SET path = ?, inode = ?, read = ? WHERE n = ?')
  const addSaid = db.prepare('INSERT INTO said (rowid, text) VALUES (?, ?)')
  const dropSaid = db.prepare('DELETE FROM said WHERE rowid = ?')
  const dropChat = db.prepare('DELETE FROM chats WHERE n = ?')
  const all = db.prepare('SELECT n, id FROM chats')
  const find = db.prepare('SELECT rowid AS n FROM said WHERE said MATCH ? ORDER BY rank LIMIT ?')
  const idOf = db.prepare('SELECT id FROM chats WHERE n = ?')

  function dropGone(chats: readonly Chat[]): void {
    const here = new Set(chats.map(c => c.id))
    const gone = all.all().filter(r => !here.has(String(r.id)))
    if (!gone.length) return
    atOnce(db, () => {
      for (const { n } of gone) {
        dropSaid.run(n)
        dropChat.run(n)
      }
    })
  }

  async function readChat(chat: Chat): Promise<boolean> {
    const st = statSync(chat.path, { throwIfNoEntry: false })
    if (!st) return false
    const inode = `${st.dev}:${st.ino}`
    const had = keptOf.get(chat.id) as Kept | undefined
    if (had && had.path === chat.path && had.inode === inode && had.read === st.size) return false
    const isLonger = had !== undefined && had.path === chat.path && had.inode === inode && had.read < st.size
    const start = isLonger ? had.read : 0
    const { text, read } = st.size > start ? await readFrom(w, chat, start, st.size) : { text: '', read: 0 }
    if (isLonger && read === had.read) return false
    atOnce(db, () => {
      const before = isLonger ? String(textOf.get(had.n)?.text ?? '') : ''
      const n = had ? had.n : addChat.run(chat.id, chat.path, inode, read).lastInsertRowid
      if (had) setChat.run(chat.path, inode, read, had.n)
      if (isLonger && !text) return
      dropSaid.run(n)
      addSaid.run(n, [before, text].filter(Boolean).join('\n'))
    })
    return true
  }

  async function bringUpToDate(chats: readonly Chat[]): Promise<void> {
    const started = performance.now()
    let n = 0
    dropGone(chats)
    for (const chat of chats) {
      if (!db.isOpen) return
      try {
        // ast-grep-ignore: await-in-loop
        if (await readChat(chat)) n++
      } catch (err) {
        if (isDatabaseError(err)) throw err
        warnOnce(w.log, 'chat not indexed', err, { id: chat.id, path: chat.path })
      }
    }
    if (n) w.log.info('chats indexed', { n, of: chats.length, ms: Math.round(performance.now() - started) })
  }

  let running: Promise<void> | null = null
  return {
    sync(chats) {
      running ??= bringUpToDate(chats).finally(() => {
        running = null
      })
      return running
    },
    search(q, limit) {
      const match = matchOf(q)
      if (!match) return []
      return find.all(match, limit).map(({ n }) => ({ id: String(idOf.get(n)?.id), said: passage(String(textOf.get(n)?.text), q) }))
    },
    close: () => db.close(),
  }
}
