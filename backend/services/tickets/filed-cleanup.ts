import type { Agent } from '../../agents/classify.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { App, find } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { Closable } from '../../agents/control.ts'
import type { Result } from '../../core/result.ts'
import { isJustNow } from '../../core/steady.ts'
import { type Link, isLinked } from './board.ts'
import { STARTING_MS } from './draft-service.ts'
import type { Draft, DraftStore } from './drafts.ts'

export type FiledWorld = {
  store: DraftStore
  settings: () => Settings
  agents: () => readonly Agent[] | null
  closable: (a: Agent) => Closable
  close: (a: Agent) => Promise<Result>
  now: () => number
  log: Pick<Logger, 'info' | 'warn' | 'error'>
}

export async function closeFiledWriters(w: FiledWorld): Promise<void> {
  const due = w.store.all().filter(d => d.closing.length)
  if (!due.length) return
  if (!find(w.settings().automations, App.Jira, 'filed', 'draft')) {
    for (const d of due) w.store.put({ ...d, closing: [] })
    return
  }
  const agents = w.agents()
  if (!agents) return
  for (const d of due) {
    const left: Link[] = []
    for (const link of d.closing) if (!(await isSettled(d, link, agents, w))) left.push(link)
    const now = w.store.get(d.id)
    if (now && left.length !== d.closing.length) w.store.put({ ...now, closing: left })
  }
}

async function isSettled(d: Draft, link: Link, agents: readonly Agent[], w: FiledWorld): Promise<boolean> {
  const a = agents.find(x => isLinked(x, link))
  if (!a) return !isJustNow(link.at, STARTING_MS, w.now())
  if (a.stopped) return true
  const can = w.closable(a)
  if (can === Closable.Busy) return false
  const fields = { id: a.id, draft: d.id, key: d.filed?.key }
  if (can === Closable.Never) {
    w.log.info('ticket writer not closed', { ...fields, why: 'nothing to close' })
    return true
  }
  try {
    const r = await w.close(a)
    if (r.code === 'cannot-close') return false
    if (r.isOk) w.log.info('ticket writer closed', fields)
    else w.log.warn('ticket writer not closed', { ...fields, err: r.message })
  } catch (err) {
    w.log.error('ticket writer not closed', { ...fields, err: errorMessage(err) })
  }
  return true
}
