import { type Stats, chmodSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { dir, file } from '../core/contract.ts'
import { isRecord, readJsonFile, readPlain, readTextFile, writeAtomic } from '../core/json.ts'
import { errCode, logger } from '../core/log.ts'
import { withFileLock } from '../core/state-file.ts'

const log = logger('approvals')

const HISTORY = 'log.jsonl'
const PRIVATE = 0o700

type Waiting = { places: { old: string; now: string }[]; login: string }

const waitingFiles = (): Waiting => ({
  places: (['approvals', 'notes'] as const).map(name => ({ old: join(dir('run'), name), now: file(name) })),
  login: join(dir('closedState'), 'login'),
})

const statOf = (path: string): Stats | undefined => lstatSync(path, { throwIfNoEntry: false })
const isWaiting = (name: string): boolean => name.endsWith('.json')

function drop(path: string): void {
  if (statOf(path)?.isDirectory()) rmdirSync(path)
  else unlinkSync(path)
}

function moveIn(name: string, from: string, to: string): void {
  const path = join(from, name)
  const target = join(to, name)
  const isThere = statOf(target) !== undefined
  if (name === HISTORY) writeAtomic(target, readPlain(path) + (isThere ? readPlain(target) : ''))
  else if (isWaiting(name) && !isThere) writeAtomic(target, readPlain(path))
  drop(path)
}

function drain(from: string, to: string): number {
  if (!statOf(from)) return 0
  let moved = 0
  for (const name of readdirSync(from)) {
    try {
      moveIn(name, from, to)
      moved++
    } catch (err) {
      log.error('waiting file not moved', { path: join(from, name), to, err })
    }
  }
  rmdirSync(from)
  return moved
}

function takeIn({ old, now }: Waiting['places'][number]): number {
  const aside = `${old}.moving`
  mkdirSync(now, { recursive: true, mode: PRIVATE })
  chmodSync(now, PRIVATE)
  const left = drain(aside, now)
  if (statOf(old)?.isDirectory()) renameSync(old, aside)
  if (!statOf(old)) symlinkSync(now, old)
  return left + drain(aside, now)
}

function forgetPane(path: string): void {
  const v = readJsonFile(path, log, 'waiting file unreadable')
  if (isRecord(v) && (v.pane || v.tmux)) writeAtomic(path, JSON.stringify({ ...v, pane: '', tmux: '' }, null, 2))
}

function forgetPanes(folder: string): void {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name)
    try {
      if (isWaiting(name)) withFileLock(path, () => forgetPane(path), { log })
      else if (name !== HISTORY) drop(path)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') throw err
    }
  }
}

export function carryOver(login: string, { places, login: seen }: Waiting = waitingFiles()): void {
  for (const place of places) {
    try {
      const moved = takeIn(place)
      if (moved) log.info('waiting files moved', { from: place.old, to: place.now, n: moved })
    } catch (err) {
      log.error('waiting files not moved', { from: place.old, to: place.now, err })
    }
  }
  const had = readTextFile(seen, log)?.trim()
  if (had === login) return
  try {
    if (had) for (const { now } of places) forgetPanes(now)
    writeAtomic(seen, `${login}\n`)
  } catch (err) {
    log.warn('panes of the last login not forgotten', { path: seen, err })
  }
}
