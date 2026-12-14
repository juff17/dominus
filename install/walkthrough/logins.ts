import { CLI_DEFAULT_HOST, CLI_INSTALL, type Cli, TOKEN_VARS, loginCommand, scopeLines } from '../../backend/settings/scopes.ts'
import type { Line } from './plan.ts'

export type HostLogin = { host: string; isLoggedIn: boolean }
export type CliLogins = { cli: Cli; isInstalled: boolean; hosts: HostLogin[] }

export type LoginProbe = {
  onPath: (cmd: string) => boolean
  loggedIn: (cli: Cli, host: string) => boolean
}

export const CLIS: readonly Cli[] = ['gh', 'glab']

export const hostsFor = (cli: Cli, listed: readonly string[]): string[] => (listed.length ? [...listed] : [CLI_DEFAULT_HOST[cli]])

const FORGE: Record<Cli, string> = { gh: 'GitHub', glab: 'GitLab' }

// A CLI left out of `listed` is one whose forge is turned off in Settings, so it isn't checked.
export function checkLogins(listed: Partial<Record<Cli, readonly string[]>>, probe: LoginProbe): CliLogins[] {
  return CLIS.flatMap(cli => {
    const hosts = listed[cli]
    if (!hosts) return []
    const isInstalled = probe.onPath(cli)
    return [{ cli, isInstalled, hosts: hostsFor(cli, hosts).map(host => ({ host, isLoggedIn: isInstalled && probe.loggedIn(cli, host) })) }]
  })
}

export const tokenVarsSet = (environ: Record<string, string | undefined>): string[] => CLIS.flatMap(cli => TOKEN_VARS[cli].filter(k => !!environ[k]))

export function loginLines(found: readonly CliLogins[], environ: Record<string, string | undefined>): Line[] {
  const vars = tokenVarsSet(environ)
  if (!found.length && !vars.length) return []
  const clis = found.map(c => c.cli)
  const lines: Line[] = [
    { text: `${clis.length ? clis.map(c => FORGE[c]).join(' and ') : 'GitHub and GitLab'} logins`, dim: `${clis.length ? clis.join(' and ') : 'gh and glab'}, for Monitors and the approvals you give`, tone: 'head' },
  ]
  const width = Math.max(...found.flatMap(c => c.hosts.map(h => h.host.length)))
  for (const c of found) {
    for (const h of c.hosts) {
      const state = !c.isInstalled ? `✗ ${c.cli} isn't installed` : h.isLoggedIn ? '✓ logged in' : `✗ not logged in: ${loginCommand(c.cli, h.host)}`
      lines.push({ text: `  ${c.cli.padEnd(4)} ${h.host.padEnd(width)}`, dim: state })
    }
    const short = !c.isInstalled || c.hosts.some(h => !h.isLoggedIn)
    if (!short) continue
    if (!c.isInstalled) lines.push({ text: `    Install ${c.cli}: ${CLI_INSTALL[c.cli]}`, tone: 'dim' })
    if (!c.isInstalled) for (const h of c.hosts) lines.push({ text: `    then ${loginCommand(c.cli, h.host)}`, tone: 'dim' })
    lines.push({ text: '    A token you make yourself needs:', tone: 'dim' }, ...scopeLines(c.cli).map(l => ({ text: `    ${l}`, tone: 'dim' as const })))
  }
  if (vars.length)
    lines.push({
      text: `  ! ${vars.join(', ')} ${vars.length > 1 ? 'are' : 'is'} exported: gh and glab use it over the login, and every agent's shell holds it. Unset it in your shell profile.`,
      tone: 'dim',
    })
  if (clis.length) lines.push({ text: `  These don't stop the install: log in any time, from a terminal or the Log in button in ${clis.map(c => `Settings › ${FORGE[c]}`).join(' and ')}.`, tone: 'dim' })
  return lines
}
