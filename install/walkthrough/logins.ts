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

export function checkLogins(listed: Record<Cli, readonly string[]>, probe: LoginProbe): CliLogins[] {
  return CLIS.map(cli => {
    const isInstalled = probe.onPath(cli)
    return { cli, isInstalled, hosts: hostsFor(cli, listed[cli]).map(host => ({ host, isLoggedIn: isInstalled && probe.loggedIn(cli, host) })) }
  })
}

export const tokenVarsSet = (environ: Record<string, string | undefined>): string[] => CLIS.flatMap(cli => TOKEN_VARS[cli].filter(k => !!environ[k]))

export function loginLines(found: readonly CliLogins[], environ: Record<string, string | undefined>): Line[] {
  const lines: Line[] = [{ text: 'GitHub and GitLab logins', dim: 'gh and glab, for Monitors and the approvals you give', tone: 'head' }]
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
  const vars = tokenVarsSet(environ)
  if (vars.length)
    lines.push({
      text: `  ! ${vars.join(', ')} ${vars.length > 1 ? 'are' : 'is'} exported: gh and glab use it over the login, and every agent's shell holds it. Unset it in your shell profile.`,
      tone: 'dim',
    })
  lines.push({ text: "  These don't stop the install: log in any time, from a terminal or the Log in button in Settings › GitHub and Settings › GitLab.", tone: 'dim' })
  return lines
}
