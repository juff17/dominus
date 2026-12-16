import { CallFailed, type ForgeId, failure } from '../core/forge.ts'
import { rec, records, str } from '../core/json.ts'
import type { Logger } from '../core/log.ts'
import { type ForgeApp, type Person, type Rule, USER, appOf, personOf } from '../settings/automations.ts'
import type { HostResult } from './monitors/forge.ts'

export type Host = { forge: ForgeId; host: string }
export type Looked = { status: 'found'; person: Person } | { status: 'missing'; bot: string } | { status: 'unchecked' | 'off' | 'invalid' }

export type PeopleWorld = {
  hosts: () => readonly Host[]
  seen: () => readonly HostResult[]
  saved: () => readonly Person[]
  save: (people: readonly Person[]) => void
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  log: Pick<Logger, 'info' | 'warn'>
}

const isNamed = (name: string) => (p: Person): boolean => p.name.toLowerCase() === name.toLowerCase()

export function seenPeople(hosts: readonly HostResult[]): Person[] {
  const out = new Map<string, Person>()
  const add = (app: ForgeApp, name: string, isBot: boolean, me: string): void => {
    const key = `${app} ${name.toLowerCase()}`
    if (USER.test(name) && name.toLowerCase() !== me.toLowerCase() && !out.has(key)) out.set(key, { app, name, isBot })
  }
  for (const h of hosts) {
    const app = appOf(h.forge)
    for (const pr of [...h.prs].sort((a, b) => b.createdAt - a.createdAt)) {
      add(app, pr.isBot && !pr.author.endsWith('[bot]') ? `${pr.author}[bot]` : pr.author, pr.isBot === true, h.me)
      for (const name of pr.reviews.approvedBy) add(app, name, name.endsWith('[bot]'), h.me)
    }
  }
  return [...out.values()]
}

export function unknownNames(app: ForgeApp, rules: readonly Rule[], known: readonly Person[]): string[] {
  const mine = known.filter(p => p.app === app)
  return rules.map(r => personOf(r.which)).filter(name => name && !mine.some(isNamed(name)))
}

const isMissing = (err: unknown): boolean => /HTTP 404|"status":\s*"404"|Not Found/i.test(err instanceof CallFailed ? `${err.message} ${err.out}` : String(err))

async function ask(w: PeopleWorld, h: Host, name: string): Promise<Person | null> {
  if (h.forge === 'gl') {
    const hit = records(await w.call('gl', h.host, `users?username=${encodeURIComponent(name)}`)).find(u => str(u.username).toLowerCase() === name.toLowerCase())
    return hit ? { app: 'gitlab', name: str(hit.username), isBot: hit.bot === true } : null
  }
  try {
    const u = rec(await w.call('gh', h.host, `users/${encodeURIComponent(name)}`))
    return u.type === 'User' || u.type === 'Bot' ? { app: 'github', name: str(u.login), isBot: u.type === 'Bot' } : null
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
}

async function askAll(w: PeopleWorld, hosts: readonly Host[], name: string): Promise<Person | 'missing' | 'unchecked'> {
  let failed = false
  for (const h of hosts) {
    try {
      const hit = await ask(w, h, name)
      if (hit && USER.test(hit.name)) return hit
    } catch (err) {
      failed = true
      const { why, err: message, fields } = failure(err)
      w.log.warn('username not checked', { host: h.host, why, err: message, ...fields })
    }
  }
  return failed ? 'unchecked' : 'missing'
}

export async function lookUp(w: PeopleWorld, app: ForgeApp, typed: string): Promise<Looked> {
  const name = typed.trim().replace(/^@/, '')
  if (!USER.test(name)) return { status: 'invalid' }
  const saved = w.saved().find(p => p.app === app && isNamed(name)(p))
  if (saved) return { status: 'found', person: saved }
  const keep = (person: Person): Looked => {
    w.save([...w.saved().filter(p => p.app !== app || !isNamed(person.name)(p)), person])
    w.log.info('username added', { app, bot: person.isBot })
    return { status: 'found', person }
  }
  const seen = seenPeople(w.seen()).find(p => p.app === app && isNamed(name)(p))
  if (seen) return keep(seen)
  const hosts = w.hosts().filter(h => appOf(h.forge) === app)
  if (!hosts.length) return { status: 'off' }
  const hit = await askAll(w, hosts, name)
  if (typeof hit === 'object') return keep(hit)
  if (hit === 'unchecked') return { status: 'unchecked' }
  const bot = app === 'github' && !name.endsWith('[bot]') ? await askAll(w, hosts, `${name}[bot]`) : 'missing'
  return { status: 'missing', bot: typeof bot === 'object' ? bot.name : '' }
}
