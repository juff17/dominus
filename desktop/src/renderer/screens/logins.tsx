import { D, act, enc, opened, useApi } from '../api.ts'
import { runInTermPanel } from './termpanel.tsx'

export const Cli = { Gh: 'gh', Glab: 'glab' } as const
export type Cli = (typeof Cli)[keyof typeof Cli]
const TokenSource = { Keyring: 'keyring', File: 'file', Env: 'env' } as const
type TokenSource = (typeof TokenSource)[keyof typeof TokenSource]
const LoginState = { Checking: 'checking', In: 'in', Out: 'out', Missing: 'missing', Failed: 'failed' } as const
type LoginState = (typeof LoginState)[keyof typeof LoginState]
export type Login = {
  cli: Cli
  host: string
  state: LoginState
  account: string
  source: TokenSource | null
  envVar: string
  missingScopes: string[]
  err: string
  at: number
  argv: string[]
  command: string
  scopesArgv: string[]
  install: string
  isEnterprise: boolean
}

const FORGE: Record<Cli, string> = { gh: 'GitHub', glab: 'GitLab' }

export const useLogins = () => useApi<{ logins: Login[] }>('/v1/logins')

export const recheck = (l: Pick<Login, 'cli' | 'host'>) => act('POST', `/v1/logins/check?cli=${enc(l.cli)}&host=${enc(l.host)}`)

export const logIn = (l: Pick<Login, 'cli' | 'host' | 'argv'>, argv = l.argv, after?: () => void): void =>
  runInTermPanel(argv, () => {
    void recheck(l).then(() => after?.())
  })

const CLI_OF: Record<string, Cli> = { gh: Cli.Gh, gl: Cli.Glab }
const loginArgv = (cli: Cli, host: string): string[] => (cli === Cli.Gh ? ['gh', 'auth', 'login', '--hostname', host] : ['glab', 'auth', 'login', '--use-keyring', '--hostname', host])

export type ReadHost = { forge: string; host: string; at: number; isOk: boolean; why?: string; err?: string }

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function hostProblem(h: ReadHost, l?: Login): { text: string; action: 'login' | 'install' | null; cli: Cli } {
  const cli = CLI_OF[h.forge] ?? Cli.Gh
  if (h.why === 'auth') {
    if (l?.source === TokenSource.Env && l.envVar) return { cli, action: null, text: `${cli} isn't logged in to ${h.host}: ${FORGE[cli]} refused the exported ${l.envVar}` }
    return { cli, action: LoginAction.Login, text: `${cli} isn't logged in to ${h.host}` }
  }
  if (h.why === 'missing') return { cli, action: LoginAction.Install, text: `${cli} isn't installed` }
  if (h.why === 'limited') return { cli, action: null, text: `${FORGE[cli]} is rate-limiting ${h.host}: ${h.at ? `showing what was read at ${clock(h.at)}` : 'nothing read yet'}` }
  const err = (h.err ?? '').slice(0, 140)
  return { cli, action: null, text: `${h.host} couldn't be read${err ? `: ${err}` : ''}` }
}

export function HostBanner({ h, after }: { h: ReadHost; after?: () => void }) {
  const { data } = useLogins()
  const cli = CLI_OF[h.forge] ?? Cli.Gh
  const l = data?.logins.find(x => x.cli === cli && x.host.toLowerCase() === h.host.toLowerCase())
  const p = hostProblem(h, l)
  return (
    <span class="banner" data-host-problem={h.why ?? 'failed'} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '2px 8px', fontSize: 'var(--text-sm)' }}>
      {p.text}
      {p.action === LoginAction.Login && (
        <button type="button" class="link" style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }} onClick={() => logIn({ cli, host: h.host, argv: l?.argv ?? loginArgv(cli, h.host) }, undefined, after)}>
          Log in
        </button>
      )}
      {p.action === LoginAction.Install && (
        <button type="button" class="link" style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }} onClick={() => void D().open.url(l?.install ?? (cli === Cli.Gh ? 'https://github.com/cli/cli#installation' : 'https://gitlab.com/gitlab-org/cli#installation')).then(opened)}>
          Install
        </button>
      )}
    </span>
  )
}

export type Said = { glyph: string; color: string; text: string; detail: string[] }

export function said(l: Login): Said {
  const detail: string[] = []
  if (l.state === LoginState.Checking) return { glyph: '◌', color: 'var(--sub)', text: 'checking…', detail }
  if (l.state === LoginState.Missing) return { glyph: '✗', color: 'var(--danger)', text: `${l.cli} isn't installed`, detail: [`Install it, then log in to ${l.host}.`] }
  if (l.state === LoginState.Failed) return { glyph: '!', color: 'var(--warn)', text: "couldn't check", detail: l.err ? [l.err] : [] }
  if (l.state === LoginState.Out) {
    if (l.source === TokenSource.Env && l.envVar) detail.push(`${l.envVar} is exported, so ${l.cli} uses it instead of a login, and ${FORGE[l.cli]} refused it. Unset it in your shell profile, then log in.`)
    if (l.isEnterprise) detail.push('A GitHub Enterprise host needs a login of its own, apart from github.com.')
    if (l.err) detail.push(l.err)
    return { glyph: '✗', color: 'var(--danger)', text: 'not logged in', detail }
  }
  if (l.source === TokenSource.Env && l.envVar) detail.push(`The token comes from ${l.envVar}, which wins over a login. Every agent's shell holds it too, so unset it in your shell profile and log in.`)
  if (l.missingScopes.length) detail.push(`The token lacks ${l.missingScopes.join(', ')}, which Monitors needs to read PRs.`)
  const where = l.source === TokenSource.Keyring ? 'token in your system keyring' : l.source === TokenSource.File ? `token in ${l.cli}'s config file` : ''
  const text = [l.account ? `logged in as ${l.account}` : 'logged in', where].filter(Boolean).join(' · ')
  return { glyph: detail.length ? '!' : '✓', color: detail.length ? 'var(--warn)' : 'var(--ok)', text, detail }
}

const LoginAction = { Install: 'install', Scopes: 'scopes', Login: 'login' } as const
type LoginAction = (typeof LoginAction)[keyof typeof LoginAction]
export const actionOf = (l: Login): LoginAction | null =>
  l.state === LoginState.Missing ? LoginAction.Install : l.source === TokenSource.Env ? null : l.state === LoginState.In ? (l.scopesArgv.length ? LoginAction.Scopes : null) : LoginAction.Login

export function LoginButtons({ l }: { l: Login }) {
  const action = actionOf(l)
  return (
    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
      {action === LoginAction.Install && (
        <button type="button" class="b b-line" onClick={() => void D().open.url(l.install).then(opened)}>
          Install {l.cli}
        </button>
      )}
      {action === LoginAction.Scopes && (
        <button type="button" class="b b-accent" onClick={() => logIn(l, l.scopesArgv)}>
          Add scopes
        </button>
      )}
      {action === LoginAction.Login && (
        <button type="button" class="b b-accent" disabled={l.state === LoginState.Checking} onClick={() => logIn(l)}>
          Log in
        </button>
      )}
      <button type="button" class="b b-line" disabled={l.state === LoginState.Checking} onClick={() => void recheck(l)}>
        Re-check
      </button>
    </div>
  )
}

export function ForgeLoginRow({ cli, label, sub }: { cli: Cli; label: string; sub: string }) {
  const { data } = useLogins()
  const mine = (data?.logins ?? []).filter(l => l.cli === cli)
  return (
    <section data-setting-fact={`${cli}-login`} aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 0', borderBottom: '1px solid var(--hairline)' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <b style={{ fontWeight: 600 }}>{label}</b>
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          {sub}
        </span>
      </div>
      {!data ? (
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          Reading logins…
        </span>
      ) : !mine.length ? (
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          Add a host above to check its login.
        </span>
      ) : (
        <div class="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {mine.map(l => {
            const s = said(l)
            return (
              <div key={l.host} data-login={`${l.cli} ${l.host}`} data-login-state={l.state} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ color: s.color, fontWeight: 700, width: 14, textAlign: 'center', flexShrink: 0 }}>{s.glyph}</span>
                <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <span>
                    <span class="mono">{l.host}</span>
                    <span class="sub"> · {s.text}</span>
                  </span>
                  {s.detail.map(d => (
                    <span key={d} class="sub" style={{ fontSize: 'var(--text-sm)', overflowWrap: 'anywhere' }}>
                      {d}
                    </span>
                  ))}
                </div>
                <LoginButtons l={l} />
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
