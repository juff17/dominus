import { readFileSync, statSync } from 'node:fs'
import type { ForgeId } from '../../core/forge.ts'
import { logger, warnOnce } from '../../core/log.ts'
import { prRef, sameUrl } from '../../core/pr-label.ts'
import { gitConfigOf, remoteKey, remotesIn, repoKey, repoRootOf } from './checkout.ts'
import type { HostResult, Pr } from './prs.ts'

export type AgentPr = { forge: ForgeId; host: string; repo: string; number: number; url: string; title: string; ref: string }

export type PrsOf = (a: { id: string; cwd: string; branch: string }) => AgentPr[]
export type RemotesOf = (cwd: string) => ReadonlySet<string>

const NONE: ReadonlySet<string> = new Set()
const log = logger('monitors')

const agentPr = (p: Pr): AgentPr => ({ forge: p.forge, host: p.host, repo: p.repo, number: p.number, url: p.url, title: p.title, ref: prRef(p.forge, p.number) })
const byNumber = (a: AgentPr, b: AgentPr): number => a.number - b.number

export function withOpened(found: readonly AgentPr[], opened: readonly string[], hosts: readonly HostResult[]): AgentPr[] {
  const all = new Map(found.map(p => [sameUrl(p.url), p]))
  const urls = new Set(opened.map(sameUrl))
  if (urls.size)
    for (const p of hosts.flatMap(h => h.prs)) {
      const url = sameUrl(p.url)
      if (urls.has(url) && !all.has(url)) all.set(url, agentPr(p))
    }
  return [...all.values()].sort(byNumber)
}

export function prsOfAgent(agent: { cwd: string; branch: string }, hosts: readonly HostResult[], remotes: RemotesOf, isCounted: (p: Pr) => boolean = () => true): AgentPr[] {
  if (!agent.branch || !agent.cwd) return []
  const mine = remotes(agent.cwd)
  if (!mine.size) return []
  const found = new Map<string, AgentPr>()
  for (const h of hosts) {
    for (const p of h.prs) {
      if (p.head !== agent.branch || !mine.has(repoKey(p.host, p.repo)) || found.has(p.url) || !isCounted(p)) continue
      found.set(p.url, agentPr(p))
    }
  }
  return [...found.values()].sort(byNumber)
}

export function checkoutRemotes(): RemotesOf {
  const configs = new Map<string, string>()
  const read = new Map<string, { mtime: number; keys: ReadonlySet<string> }>()
  return cwd => {
    let config = configs.get(cwd)
    if (!config) {
      const root = repoRootOf(cwd)
      config = (root && gitConfigOf(root)) || undefined
      if (!config) return NONE
      configs.set(cwd, config)
    }
    try {
      const st = statSync(config, { throwIfNoEntry: false })
      if (!st) return NONE
      const had = read.get(config)
      if (had && had.mtime === st.mtimeMs) return had.keys
      const keys = new Set(remotesIn(readFileSync(config, 'utf8')).flatMap(u => remoteKey(u) ?? []))
      read.set(config, { mtime: st.mtimeMs, keys })
      return keys
    } catch (err) {
      warnOnce(log, 'remotes unreadable', err, { path: config })
      return NONE
    }
  }
}
