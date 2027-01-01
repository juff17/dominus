import type { Settings } from '../../settings/catalog.ts'
import { ForgeId, parseRemote } from '../../core/forge.ts'
import { type ForgeApp, appOf } from '../../settings/automations.ts'
import type { HostResult } from './prs.ts'

export type HostSettings = Pick<Settings, 'monitors.github' | 'monitors.githubHosts' | 'monitors.gitlab' | 'monitors.gitlabHosts'>

export const configuredHosts = (v: HostSettings): { forge: ForgeId; host: string }[] => [
  ...(v['monitors.github'] ? v['monitors.githubHosts'] : []).map(host => ({ forge: ForgeId.Gh, host })),
  ...(v['monitors.gitlab'] ? v['monitors.gitlabHosts'] : []).map(host => ({ forge: ForgeId.Gl, host })),
]

const withoutPort = (host: string): string => host.toLowerCase().replace(/:\d+$/, '')

export function appOfRemote(url: string, v: HostSettings): ForgeApp | null {
  const host = parseRemote(url)[0].toLowerCase()
  const found = host ? configuredHosts(v).find(h => withoutPort(h.host) === host) : undefined
  return found ? appOf(found.forge) : null
}

export const inUse = <H extends { forge: string; host: string }>(hosts: readonly H[], v: HostSettings): H[] => {
  const want = configuredHosts(v)
  return hosts.filter(h => want.some(x => x.forge === h.forge && x.host === h.host))
}

export function projectsOf(forge: ForgeId, host: string, configured: readonly string[], prHosts: readonly HostResult[], checkouts: Iterable<string>): string[] {
  const h = host.toLowerCase()
  const bare = withoutPort(host)
  const out = new Map<string, string>()
  const add = (p: string) => {
    if (p && !out.has(p.toLowerCase())) out.set(p.toLowerCase(), p)
  }
  for (const p of configured) if (p.toLowerCase().startsWith(`${h}/`)) add(p.slice(host.length + 1))
  for (const x of prHosts) if (x.forge === forge && x.host.toLowerCase() === h) for (const pr of x.prs) if (pr.mine) add(pr.repo)
  for (const k of checkouts) if (k.startsWith(`${bare}/`)) add(k.slice(bare.length + 1))
  return [...out.values()]
}
