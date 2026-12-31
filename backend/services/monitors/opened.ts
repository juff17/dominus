import { rec, str } from '../../core/json.ts'
import type { Stored } from '../proposals/types.ts'
import type { Pr } from '../../clients/forge/prs.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { type PrRef, parsePrUrl } from '../../core/pr-url.ts'

export type OpenedPr = PrRef & { url: string; openedBy?: string }
export type AutoPr = OpenedPr & Pick<Pr, 'author' | 'mine' | 'createdAt'>

export function openedPr(p: Stored): OpenedPr | null {
  if (p.kind !== 'open' || p.status !== 'done') return null
  const url = str(rec(p.result).url)
  const pr = parsePrUrl(url)
  return pr && { ...pr, url, openedBy: str(p.claude_session) }
}

export function unlisted(opened: readonly AutoPr[], listed: readonly AutoPr[]): AutoPr[] {
  const known = new Set(listed.map(pr => sameUrl(pr.url)))
  return [...new Map(opened.map(pr => [sameUrl(pr.url), pr])).values()].filter(pr => !known.has(sameUrl(pr.url)))
}
