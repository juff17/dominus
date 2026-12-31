import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { type ApiReply, call } from '../core/api.ts'
import { num, rec, records, str } from '../core/json.ts'
import { errCode } from '../core/log.ts'
import { StartedBy, ensureApi } from '../core/start.ts'

type Say = (line: string) => void
type Moving = typeof import('../services/data/public.ts')

const LAYOUT = join('backend', 'services', 'data', 'layout.json')

const DATA_USAGE = `usage: dominus data [command]

  (none)            say where your data is, how much there is, and list the backups
  check             look the database over, and take in what an older version saved
  export <folder>   write everything to files in a new folder
  restore [backup]  go back to the newest backup, or the one you name; what is
                    there now is backed up first
  keep <database|files>
                    pick a side for records that two versions of Dominus changed`

export function layoutIn(dir: string): number {
  try {
    return num(rec(JSON.parse(readFileSync(join(dir, LAYOUT), 'utf8'))).layout)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return 0
    throw err
  }
}

export const moving = (): Promise<Moving> => import('../services/data/public.ts')

const mb = (n: number): string => (n < 1_000_000 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / 1_000_000).toFixed(1)} MB`)
const when = (at: number): string => new Date(at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

async function asked(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  if (!(await ensureApi(StartedBy.Command))) throw new Error('dominusd isn’t answering. See its log')
  const r: ApiReply = await call(method, path, body)
  const said = rec(r.body)
  if (r.status < 300) return said
  throw new Error([str(said.title), str(said.detail)].filter(Boolean).join(': ') || `dominusd answered ${r.status}`)
}

async function show(say: Say): Promise<{ isInDatabase: boolean }> {
  const d = await asked('GET', '/v1/data')
  if (d.isInDatabase !== true) {
    say(`Your data is in files, not in the database. ${str(d.why)}`)
    return { isInDatabase: false }
  }
  say(`${str(d.path)}  ${mb(num(d.size))}`)
  for (const r of records(d.records)) say(`  ${String(num(r.n)).padStart(6)}  ${str(r.what)}`)
  const backups = records(d.backups)
  say(backups.length ? 'Backups, newest first:' : 'No backup yet. Dominus makes one a day.')
  for (const b of backups) say(`  ${str(b.name)}  ${when(num(b.at))}  ${mb(num(b.size))}`)
  if (str(d.backupError)) say(`The last backup failed: ${str(d.backupError)}`)
  for (const u of records(d.unread)) say(`Not read: ${str(u.path)} (${str(u.err)})${str(u.copy) ? `, copied to ${str(u.copy)}` : ''}`)
  for (const x of records(d.differences)) say(`Changed by two versions: ${str(x.words)} ${str(x.id)}`)
  return { isInDatabase: true }
}

async function check(say: Say): Promise<number> {
  const { problems, failed, tookIn } = await asked('POST', '/v1/data/check')
  const bad = strings(problems)
  const missed = strings(failed)
  for (const p of bad) say(`Problem: ${p}`)
  for (const path of missed) say(`Not looked at: ${path}. The log says why.`)
  const n = rec(tookIn)
  const taken = num(n.added) + num(n.updated) + num(n.removed)
  if (taken) say(`Took in ${taken} records an older version of Dominus saved.`)
  const { isInDatabase } = await show(say)
  if (bad.length) say('The database is damaged. Run dominus data restore.')
  else if (!isInDatabase) say('There is no database to look over.')
  else say(missed.length ? 'The database is well, but some old files weren’t taken in.' : 'The data is well.')
  return bad.length || missed.length || !isInDatabase ? 1 : 0
}

async function exportTo(folder: string | undefined, say: Say): Promise<number> {
  if (!folder) throw new Error('export to which folder? dominus data export <folder>')
  const to = isAbsolute(folder) ? folder : resolve(folder)
  const { files } = await asked('POST', '/v1/data/export', { folder: to })
  say(`Wrote ${num(files)} files to ${to}`)
  return 0
}

async function keep(side: string | undefined, say: Say): Promise<number> {
  if (side !== 'database' && side !== 'files') throw new Error('keep which? dominus data keep database, or dominus data keep files')
  const { n, kept } = await asked('POST', '/v1/data/differences', { keep: side })
  const stayed = num(kept)
  if (stayed) say(stayed === 1 ? '1 record stayed as the database has it, because it may already have been sent.' : `${stayed} records stayed as the database has them, because they may already have been sent.`)
  if (num(n) || !stayed) say(num(n) ? `Kept the ${side === 'files' ? 'files’' : 'database’s'} side of ${num(n)} records. The other side is saved in the database.` : 'There is nothing to pick.')
  return 0
}

async function restore(name: string | undefined, say: Say, stopped: (work: () => Promise<void>) => Promise<boolean>): Promise<number> {
  const { backupNamed, restoreBackup } = await moving()
  backupNamed(name)
  const isBack = await stopped(async () => {
    const { backup, present } = await restoreBackup(name)
    say(`  restored ${backup.name}, from ${when(backup.at)}`)
    say(`  what was there before is in ${present}`)
  })
  return isBack ? 0 : 1
}

export async function dataCommand([cmd, arg]: readonly string[], say: Say, stopped: (work: () => Promise<void>) => Promise<boolean>): Promise<number> {
  switch (cmd) {
    case undefined:
      await show(say)
      return 0
    case 'check':
      return check(say)
    case 'export':
      return exportTo(arg, say)
    case 'keep':
      return keep(arg, say)
    case 'restore':
      return restore(arg, say, stopped)
    default:
      say(DATA_USAGE)
      return ['help', '-h', '--help'].includes(cmd) ? 0 : 2
  }
}
