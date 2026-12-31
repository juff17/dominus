import { ROLES, type Role } from '../../agents/launch.ts'
import { ForgeId, parsePrUrl, quote } from '../../core/forge.ts'
import { num, rec, records, str } from '../../core/json.ts'
import { prRef } from '../../core/pr-label.ts'
import { repoKey } from '../../clients/forge/checkout.ts'
import { stateOf } from '../monitors/merges.ts'
import { sameUrl } from '../monitors/rows.ts'
import { sameLogin } from '../../settings/automations.ts'
import type { Links } from './board.ts'
import { type PrMark, type TrailWorld, isOnlyMine, pastOf } from './trail.ts'

type Place = { forge: ForgeId; host: string; repo: string; onlyBy?: string }
export type Unmatched = { id: string; key: string; role: Role; jobId: string | undefined; branch: string; places: Place[] }

function placesOf(cwd: string, w: TrailWorld, isMineOnly: boolean): Place[] {
  return [...w.remotes(cwd)].flatMap(remote => {
    const h = w.hosts.find(x => x.ok && remote.startsWith(repoKey(x.host, '')))
    return h ? [{ forge: h.forge, host: h.host, repo: remote.slice(repoKey(h.host, '').length), ...(isMineOnly ? { onlyBy: h.me } : {}) }] : []
  })
}

export function unmatched(links: Record<string, Links>, tickets: readonly string[], w: TrailWorld): Unmatched[] {
  return tickets.flatMap(key => {
    const roles = links[key]
    if (!roles || ROLES.some(r => roles[r]?.prs?.length)) return []
    return ROLES.flatMap(role => {
      const link = roles[role]
      const past = link && !w.live(link) ? pastOf(link, w.pasts) : undefined
      if (!past?.branch || !past.cwd) return []
      const places = placesOf(past.cwd, w, isOnlyMine(role, key, past.branch))
      return places.length ? [{ id: `${past.id} ${past.endedAt}`, key, role, jobId: link?.jobId, branch: past.branch, places }] : []
    })
  })
}

export const branchPath = (p: Pick<Place, 'forge' | 'repo'>, branch: string): string =>
  p.forge === ForgeId.Gl
    ? `projects/${quote(p.repo)}/merge_requests?scope=created_by_me&state=all&source_branch=${quote(branch)}`
    : `repos/${p.repo}/pulls?state=all&head=${quote(`${p.repo.split('/')[0]}:${branch}`)}`

export function marksIn(p: Place, branch: string, answer: unknown, now: number): PrMark[] {
  return records(answer).flatMap(a => {
    const isGitlab = p.forge === ForgeId.Gl
    const url = str(isGitlab ? a.web_url : a.html_url)
    const number = num(isGitlab ? a.iid : a.number)
    const head = isGitlab ? str(a.source_branch) : str(rec(a.head).ref)
    if (!url || !number || head !== branch) return []
    if (p.onlyBy && !isGitlab && !sameLogin(str(rec(a.user).login), p.onlyBy)) return []
    return [{ forge: p.forge, host: p.host, repo: parsePrUrl(url)?.repo.project ?? p.repo, number, url, title: str(a.title), ref: prRef(p.forge, number), state: stateOf(p.forge, a), at: Date.parse(str(a.created_at)) || now }]
  })
}

export function withMarks(links: Record<string, Links>, u: Pick<Unmatched, 'key' | 'role' | 'jobId'>, marks: readonly PrMark[]): Record<string, Links> | null {
  const link = links[u.key]?.[u.role]
  if (!link || link.jobId !== u.jobId) return null
  const had = link.prs ?? []
  const fresh = marks.filter(m => !had.some(x => sameUrl(x.url) === sameUrl(m.url)))
  return fresh.length ? { ...links, [u.key]: { ...links[u.key], [u.role]: { ...link, prs: [...had, ...fresh] } } } : null
}
