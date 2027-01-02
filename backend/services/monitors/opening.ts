import type { Agent } from '../../agents/classify.ts'
import { isIdOf } from '../../agents/owner.ts'
import type { Proposal } from '../../agents/proposals.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { sameUrl } from '../../core/pr-label.ts'
import type { Opened } from '../../clients/forge/opened.ts'

const LISTED_AFTER_MS = 60_000

function isUnlisted(o: Opened, hosts: readonly HostResult[]): boolean {
  const host = hosts.find(h => h.host === URL.parse(o.url)?.host)
  if (!host || host.prs.some(p => sameUrl(p.url) === sameUrl(o.url))) return false
  return !host.ok || host.at < o.at + LISTED_AFTER_MS
}

export const isOpeningPr = (a: Pick<Agent, 'id' | 'formerIds'>, proposals: readonly Proposal[], opened: readonly Opened[], hosts: readonly HostResult[]): boolean =>
  proposals.some(p => p.kind === 'open' && isIdOf(a, p.claude_session)) || opened.some(o => isUnlisted(o, hosts))
