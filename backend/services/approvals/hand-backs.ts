import { type Agent, AgentState, MonitorState } from '../../agents/classify.ts'
import { Nudged } from '../../agents/nudge.ts'
import { byId } from '../../agents/owner.ts'
import { Telling } from '../../agents/proposals.ts'
import { num, rec } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { handBackPrompt } from '../../core/prompts/hand-back.ts'
import { isJustNow } from '../../core/steady.ts'
import type { HandBack, Watched } from './watched.ts'

const SETTLE_MS = 10_000

type HandBackWorld = {
  kept: Pick<Watched, 'handBacks' | 'telling' | 'told'>
  agents: () => readonly Agent[] | null
  tell: (a: Agent, prompt: string) => Promise<Nudged>
  now: () => number
  log: Pick<Logger, 'info' | 'warn'>
}

const LINKS = /https?:\/\/[^\s'"]+/g

const isWatched = (a: Agent, url: string): boolean =>
  a.monitors.some(m => m.kind === 'pr-babysit' && m.state !== MonitorState.Ended && m.state !== MonitorState.Stale && (!m.command || (m.command.match(LINKS) ?? []).some(link => sameUrl(link) === sameUrl(url))))

const canHear = (a: Agent, url: string): boolean => !a.stopped && (a.state === AgentState.Idle || a.state === AgentState.Done) && !a.cut && !isWatched(a, url)

export function handBackTeller(w: HandBackWorld): () => Promise<void> {
  async function tellOne(a: Agent, { p, outcome: { id, seen, text } }: HandBack): Promise<void> {
    if (!w.kept.telling(id, seen, Telling.Sending)) return
    const r = await w.tell(a, handBackPrompt(text)).catch((err: unknown) => ({ how: Nudged.Failed, err: errorMessage(err) }))
    const fields = { id, kind: p.kind, session: a.id }
    if (r.how === Nudged.Sent) {
      w.kept.told(id, seen)
      w.log.info('hand-back told', fields)
      return
    }
    const isBusy = r.how === Nudged.Busy
    w.kept.telling(id, seen, isBusy ? null : Telling.Failed)
    if (!isBusy) w.log.warn('hand-back not told', { ...fields, how: r.how, err: r.err })
  }

  return async () => {
    const agents = w.agents()
    if (!agents) return
    const next = new Map<string, () => Promise<void>>()
    for (const h of w.kept.handBacks()) {
      const { p, outcome } = h
      if (p.telling === Telling.Sending) w.kept.telling(p.id, outcome.seen, Telling.Failed)
      if (p.telling || isJustNow(num(rec(p.result).at), SETTLE_MS, w.now())) continue
      const a = byId(agents, p.session)
      if (a && !next.has(a.id) && canHear(a, p.pr?.url ?? '')) next.set(a.id, () => tellOne(a, h))
    }
    await Promise.all([...next.values()].map(tell => tell()))
  }
}
