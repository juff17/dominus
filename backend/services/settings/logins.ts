import type { Logger } from '../../core/log.ts'
import type { Runner } from '../../core/proc.ts'
import { CLI_DEFAULT_HOST, CLI_INSTALL, Cli, loginArgv } from '../../settings/scopes.ts'

export const LoginState = { Checking: 'checking', In: 'in', Out: 'out', Missing: 'missing', Failed: 'failed' } as const
export type LoginState = (typeof LoginState)[keyof typeof LoginState]
const TokenSource = { Keyring: 'keyring', File: 'file', Env: 'env' } as const
type TokenSource = (typeof TokenSource)[keyof typeof TokenSource]

export type HostLogin = {
  cli: Cli
  host: string
  state: LoginState
  account: string
  source: TokenSource | null
  envVar: string
  missingScopes: string[]
  err: string
  at: number
}

export type LoginView = HostLogin & { argv: string[]; command: string; scopesArgv: string[]; install: string; isEnterprise: boolean }

type Block = { isOk: boolean; account: string; where: string; isActive: boolean; scopes: string[] | null; said: string }

const NEEDED_SCOPES: Record<Cli, readonly string[]> = { gh: ['repo', 'read:org'], glab: [] }

const ENV_TOKEN = /\b(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GITLAB_TOKEN|GLAB_TOKEN|GITLAB_ACCESS_TOKEN|OAUTH_TOKEN)\b/
const MARK = /^(?:[^\w(]|[Xx](?=\s))+/
const LOGGED = /^(?:[^\w(]|[Xx](?=\s))*(Logged in to|Failed to log in to)\s+(\S+?)\s+(?:account|as)\s+(\S+)\s*(?:\(([^)]*)\))?/
const REFUSAL = /not logged in|not been authenticated|has not been|failed to log in|invalid|expired|revoked|401|unauthori[sz]ed|no token/i

export function parseStatus(text: string): Block | null {
  const blocks: Block[] = []
  let last: Block | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = LOGGED.exec(line)
    if (m) {
      last = { isOk: m[1] === 'Logged in to', account: m[3], where: m[4] ?? '', isActive: false, scopes: null, said: m[1] === 'Logged in to' ? '' : line.replace(MARK, '') }
      blocks.push(last)
      continue
    }
    if (!last) continue
    if (/Active account:\s*true/i.test(line)) last.isActive = true
    const scopes = /Token scopes:\s*(.*)$/i.exec(line)
    if (scopes) last.scopes = scopes[1].trim() === 'none' ? [] : [...scopes[1].matchAll(/'([^']+)'/g)].map(x => x[1])
    if (!last.isOk && !last.said && REFUSAL.test(line)) last.said = line.replace(/^[-\s]*/, '')
  }
  return blocks.find(b => b.isOk && b.isActive) ?? blocks.find(b => b.isOk) ?? blocks[0] ?? null
}

const sourceOf = (where: string): { source: TokenSource; envVar: string } => {
  const env = ENV_TOKEN.exec(where)
  if (env) return { source: TokenSource.Env, envVar: env[1] }
  return { source: /keyring/i.test(where) ? TokenSource.Keyring : TokenSource.File, envVar: '' }
}

const refusalIn = (text: string): string =>
  text
    .split(/\r?\n/)
    .map(l => l.trim().replace(MARK, ''))
    .find(l => REFUSAL.test(l) && !/token:/i.test(l))
    ?.slice(0, 300) ?? ''

export async function checkLogin(run: Runner, cli: Cli, host: string, now: () => number = Date.now, timeoutMs = 20_000): Promise<HostLogin> {
  const r = await run([cli, 'auth', 'status', '--hostname', host], { timeout: timeoutMs, env: { ...process.env, GH_PROMPT_DISABLED: '1', GLAB_CHECK_UPDATE: 'false', NO_COLOR: '1' } })
  const base = { cli, host, account: '', source: null, envVar: '', missingScopes: [], err: '', at: now() }
  if (r.code === 'ENOENT' || /\bENOENT\b/.test(r.err)) return { ...base, state: LoginState.Missing }
  if (r.code === 'ETIMEDOUT') return { ...base, state: LoginState.Failed, err: `no answer in ${Math.round(timeoutMs / 1000)} s` }
  const text = `${r.out}\n${r.err}`
  const b = parseStatus(text)
  if (b?.isOk) {
    const needed = NEEDED_SCOPES[cli]
    const missingScopes = b.scopes?.length ? needed.filter(s => !b.scopes?.includes(s)) : []
    return { ...base, state: LoginState.In, account: b.account, ...sourceOf(b.where), missingScopes }
  }
  if (r.ok && !b) return { ...base, state: LoginState.In }
  return { ...base, state: LoginState.Out, ...(b ? sourceOf(b.where) : {}), account: b?.account ?? '', err: b?.said || refusalIn(text) }
}

export const viewOf = (l: HostLogin): LoginView => {
  const argv = loginArgv(l.cli, l.host)
  const scopesArgv = l.cli === Cli.Gh && l.missingScopes.length ? ['gh', 'auth', 'refresh', '--hostname', l.host, ...l.missingScopes.flatMap(s => ['-s', s])] : []
  return { ...l, argv, command: argv.join(' '), scopesArgv, install: CLI_INSTALL[l.cli].split(' ')[0], isEnterprise: l.cli === Cli.Gh && l.host !== CLI_DEFAULT_HOST.gh }
}

export type LoginTarget = { cli: Cli; host: string }

export type LoginsOptions = {
  run: Runner
  targets: () => LoginTarget[]
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  changed: () => void
  now?: () => number
  staleMs?: number
  recheckMs?: number
}

export type Logins = {
  view: () => LoginView[]
  check: (only?: LoginTarget) => Promise<LoginView[]>
  stale: (only: LoginTarget) => void
  version: () => unknown[]
}

const keyOf = (t: LoginTarget): string => `${t.cli} ${t.host.toLowerCase()}`

export function logins({ run, targets, log, changed, now = Date.now, staleMs = 10 * 60_000, recheckMs = 60_000 }: LoginsOptions): Logins {
  const known = new Map<string, HostLogin>()
  const busy = new Map<string, Promise<HostLogin>>()

  const one = (t: LoginTarget): Promise<HostLogin> => {
    const k = keyOf(t)
    const running = busy.get(k)
    if (running) return running
    const started = now()
    log.debug('login check started', { id: t.host, cli: t.cli })
    const p = checkLogin(run, t.cli, t.host, now)
      .then(l => {
        const was = known.get(k)?.state
        known.set(k, l)
        const fields = { id: t.host, cli: t.cli, state: l.state, source: l.source, ms: now() - started, ...(l.missingScopes.length ? { missingScopes: l.missingScopes } : {}) }
        if (was !== l.state) log.info('login checked', fields)
        else log.debug('login checked', fields)
        return l
      })
      .catch((err: unknown) => {
        const l: HostLogin = { cli: t.cli, host: t.host, state: LoginState.Failed, account: '', source: null, envVar: '', missingScopes: [], err: err instanceof Error ? err.message : String(err), at: now() }
        known.set(k, l)
        log.warn('login not checked', { id: t.host, cli: t.cli, ms: now() - started, err: l.err })
        return l
      })
      .finally(() => {
        busy.delete(k)
        changed()
      })
    busy.set(k, p)
    changed()
    return p
  }

  const current = (t: LoginTarget): LoginView => {
    const k = keyOf(t)
    const l = known.get(k)
    if (busy.has(k) || !l) return viewOf({ cli: t.cli, host: t.host, state: LoginState.Checking, account: l?.account ?? '', source: l?.source ?? null, envVar: l?.envVar ?? '', missingScopes: [], err: '', at: l?.at ?? 0 })
    return viewOf(l)
  }

  return {
    view() {
      const all = targets()
      for (const t of all) {
        const l = known.get(keyOf(t))
        if (!busy.has(keyOf(t)) && (!l || Math.abs(now() - l.at) > staleMs)) void one(t)
      }
      return all.map(current)
    },
    async check(only) {
      const all = only ? [only] : targets()
      await Promise.all(all.map(one))
      return all.map(current)
    },
    stale(only) {
      const l = known.get(keyOf(only))
      if (l?.state === LoginState.In && !busy.has(keyOf(only)) && Math.abs(now() - l.at) > recheckMs) void one(only)
    },
    version: () => [...known.values()].map(l => [l.cli, l.host, l.state, l.at, l.account, l.missingScopes.length]).concat([[...busy.keys()]]),
  }
}
