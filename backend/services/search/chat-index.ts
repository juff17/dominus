import { closeSync, createReadStream, mkdirSync, openSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { HookedId } from '../../agents/coders/coder.ts'
import { wordsOf } from '../../core/find.ts'
import type { Logger } from '../../core/log.ts'

const VERSION = 1
const CHUNK = 1 << 20
const BUSY_MS = 2000
const SNIPPET_WORDS = 16
const SHORTEST = 2
const LINE_END = 10

export type Chat = { id: string; path: string; coder?: HookedId }
type Found = { id: string; said: string }
type ChatIndexWorld = {
  file: string
  log: Pick<Logger, 'info' | 'warn'>
  saidOn: (line: string, chat: Chat) => string[]
}
export type ChatIndex = {
  sync: (chats: readonly Chat[]) => Promise<void>
  search: (q: string, limit: number) => Found[]
  close: () => void
}

type Kept = { n: number; path: string; inode: string; read: number }

const SCHEMA = `
  CREATE TABLE chats (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, path TEXT NOT NULL, inode TEXT NOT NULL, read INTEGER NOT NULL);
  CREATE VIRTUAL TABLE said USING fts5(text, tokenize = 'porter unicode61');
  PRAGMA user_version = ${VERSION};
`

function openFile(file: string): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true })
  closeSync(openSync(file, 'a', 0o600))
  const db = new DatabaseSync(file)
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`)
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (version === 0) db.exec(`BEGIN; ${SCHEMA} COMMIT;`)
    else if (version !== VERSION) throw new Error(`chat index has version ${String(version)}, not ${VERSION}`)
    db.prepare('SELECT count(*) FROM chats').get()
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

function open({ file, log }: ChatIndexWorld): DatabaseSync {
  try {
    return openFile(file)
  } catch (err) {
    log.warn('chat index rebuilt', { path: file, err })
    for (const end of ['', '-wal', '-shm']) rmSync(`${file}${end}`, { force: true })
    return openFile(file)
  }
}

const quoted = (s: string): string => `"${s.replaceAll('"', '""')}"*`

function matchOf(q: string): string | null {
  const words = wordsOf(q).filter(w => /[\p{L}\p{N}]/u.test(w))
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
  const db = open(w)
  const keptOf = db.prepare('SELECT n, path, inode, read FROM chats WHERE id = ?')
  const textOf = db.prepare('SELECT text FROM said WHERE rowid = ?')
  const addChat = db.prepare('INSERT INTO chats (id, path, inode, read) VALUES (?, ?, ?, ?)')
  const setChat = db.prepare('UPDATE chats SET path = ?, inode = ?, read = ? WHERE n = ?')
  const addSaid = db.prepare('INSERT INTO said (rowid, text) VALUES (?, ?)')
  const dropSaid = db.prepare('DELETE FROM said WHERE rowid = ?')
  const dropChat = db.prepare('DELETE FROM chats WHERE n = ?')
  const all = db.prepare('SELECT n, id FROM chats')
  const find = db.prepare(`SELECT chats.id AS id, snippet(said, 0, '', '', '…', ${SNIPPET_WORDS}) AS said FROM said JOIN chats ON chats.n = said.rowid WHERE said MATCH ? ORDER BY bm25(said) LIMIT ?`)

  function atOnce(work: () => void): void {
    db.exec('BEGIN IMMEDIATE')
    try {
      work()
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }

  function dropGone(chats: readonly Chat[]): void {
    const here = new Set(chats.map(c => c.id))
    const gone = all.all().filter(r => !here.has(String(r.id)))
    if (!gone.length) return
    atOnce(() => {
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
    atOnce(() => {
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
    try {
      dropGone(chats)
    } catch (err) {
      w.log.warn('old chats not dropped', { err })
    }
    for (const chat of chats) {
      if (!db.isOpen) return
      try {
        // ast-grep-ignore: await-in-loop
        if (await readChat(chat)) n++
      } catch (err) {
        w.log.warn('chat not indexed', { id: chat.id, path: chat.path, err })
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
      return find.all(match, limit).map(r => ({ id: String(r.id), said: String(r.said).replace(/\s+/g, ' ').trim() }))
    },
    close: () => db.close(),
  }
}
