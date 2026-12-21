import { D, act, enc, opened, useApi } from '../api.ts'
import { timeOf } from '../clock.ts'
import { Banner } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { type Look, Tone, lookOf } from '../states.ts'
import { ICON, Icon } from '../ui.tsx'
import { SettingRow } from './settingrow.tsx'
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
export const forgeName = (forge: string): string => FORGE[CLI_OF[forge] ?? Cli.Gh]
const loginArgv = (cli: Cli, host: string): string[] => (cli === Cli.Gh ? ['gh', 'auth', 'login', '--hostname', host] : ['glab', 'auth', 'login', '--use-keyring', '--hostname', host])

export type ReadHost = { forge: string; host: string; at: number; isOk: boolean; isPartial?: boolean; why?: string; err?: string }

export function hostProblem(h: ReadHost, l?: Login): { text: string; action: 'login' | 'install' | null; cli: Cli } {
  const cli = CLI_OF[h.forge] ?? Cli.Gh
  if (h.isOk && h.isPartial) return { cli, action: null, text: `Some PRs on ${h.host} weren’t read` }
  if (h.why === 'auth') {
    if (l?.source === TokenSource.Env && l.envVar) return { cli, action: null, text: `${cli} isn’t logged in to ${h.host}: ${FORGE[cli]} refused the exported ${l.envVar}` }
    return { cli, action: LoginAction.Login, text: `${cli} isn’t logged in to ${h.host}` }
  }
  if (h.why === 'missing') return { cli, action: LoginAction.Install, text: `${cli} isn’t installed` }
  if (h.why === 'limited') return { cli, action: null, text: `${FORGE[cli]} is rate-limiting ${h.host}: ${h.at ? `showing what was read at ${timeOf(h.at)}` : 'nothing read yet'}` }
  const err = (h.err ?? '').slice(0, 140)
  return { cli, action: null, text: `Couldn’t read ${h.host}${err ? `: ${err}` : ''}` }
}

const WARNS: ReadonlySet<string> = new Set(['auth', 'missing', 'limited', 'partial'])

export function HostBanner({ h, after }: { h: ReadHost; after?: () => void }) {
  const { data } = useLogins()
  const cli = CLI_OF[h.forge] ?? Cli.Gh
  const l = data?.logins.find(x => x.cli === cli && x.host.toLowerCase() === h.host.toLowerCase())
  const p = hostProblem(h, l)
  const why = h.why ?? (h.isOk ? 'partial' : 'failed')
  return (
    <span class="host-problem" data-host-problem={why}>
      <Banner isSmall tone={WARNS.has(why) ? Tone.Warn : Tone.Danger}>
        {p.text}
        {p.action === LoginAction.Login && (
          <button type="button" class="link quiet-link" onClick={() => logIn({ cli, host: h.host, argv: l?.argv ?? loginArgv(cli, h.host) }, undefined, after)}>
            Log in
          </button>
        )}
        {p.action === LoginAction.Install && (
          <button type="button" class="link quiet-link" onClick={() => void D().open.url(l?.install ?? (cli === Cli.Gh ? 'https://github.com/cli/cli#installation' : 'https://gitlab.com/gitlab-org/cli#installation')).then(opened)}>
            Install
            <Icon d={ICON.external} size={12} width={2.2} />
          </button>
        )}
      </Banner>
    </span>
  )
}

type Said = { look: Look; detail: string[] }

function said(l: Login): Said {
  const detail: string[] = []
  if (l.state === LoginState.Checking) return { look: lookOf('◌', Tone.Quiet, 'checking…'), detail }
  if (l.state === LoginState.Missing) return { look: lookOf('✗', Tone.Danger, `${l.cli} isn’t installed`), detail: [`Install it, then log in to ${l.host}.`] }
  if (l.state === LoginState.Failed) return { look: lookOf('▲', Tone.Warn, 'couldn’t check'), detail: l.err ? [l.err] : [] }
  if (l.state === LoginState.Out) {
    if (l.source === TokenSource.Env && l.envVar) detail.push(`${l.envVar} is exported, so ${l.cli} uses it instead of a login, and ${FORGE[l.cli]} refused it. Unset it in your shell profile, then log in.`)
    if (l.isEnterprise) detail.push('A GitHub Enterprise host needs a login of its own, apart from github.com.')
    if (l.err) detail.push(l.err)
    return { look: lookOf('✗', Tone.Danger, 'not logged in'), detail }
  }
  if (l.source === TokenSource.Env && l.envVar) detail.push(`The token comes from ${l.envVar}, which wins over a login. Every agent’s shell holds it too, so unset it in your shell profile and log in.`)
  if (l.missingScopes.length) detail.push(`The token lacks ${l.missingScopes.join(', ')}, which Monitors needs to read PRs.`)
  const where = l.source === TokenSource.Keyring ? 'token in your system keyring' : l.source === TokenSource.File ? `token in ${l.cli}’s config file` : ''
  const text = [l.account ? `logged in as ${l.account}` : 'logged in', where].filter(Boolean).join(' · ')
  return { look: detail.length ? lookOf('▲', Tone.Warn, text) : lookOf('✓', Tone.Ok, text), detail }
}

const LoginAction = { Install: 'install', Scopes: 'scopes', Login: 'login' } as const
type LoginAction = (typeof LoginAction)[keyof typeof LoginAction]
const actionOf = (l: Login): LoginAction | null =>
  l.state === LoginState.Missing ? LoginAction.Install : l.source === TokenSource.Env ? null : l.state === LoginState.In ? (l.scopesArgv.length ? LoginAction.Scopes : null) : LoginAction.Login

function LoginButtons({ l }: { l: Login }) {
  const action = actionOf(l)
  return (
    <div class="login-buttons">
      <button type="button" class="b b-line" disabled={l.state === LoginState.Checking} onClick={() => void recheck(l)}>
        Check again
      </button>
      {action === LoginAction.Install && (
        <button type="button" class="b b-line" onClick={() => void D().open.url(l.install).then(opened)}>
          Install {l.cli}
          <Icon d={ICON.external} size={12} width={2.2} />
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
    </div>
  )
}

export function ForgeLoginRow({ cli, label, sub }: { cli: Cli; label: string; sub: string }) {
  const { data, error } = useLogins()
  const mine = (data?.logins ?? []).filter(l => l.cli === cli)
  return (
    <SettingRow isStacked data={{ 'data-setting-fact': `${cli}-login` }} label={label} sub={sub}>
      {!data && error ? (
        <ReadError isBare what="the logins" why={error} />
      ) : !mine.length ? (
        <span class="sub">{data ? 'Add a host above to check its login.' : 'Reading the logins…'}</span>
      ) : (
        <div class="card logins">
          {mine.map(l => {
            const s = said(l)
            return (
              <div key={l.host} data-login={`${l.cli} ${l.host}`} data-login-state={l.state}>
                <b class="login-glyph" style={{ color: s.look.color }}>
                  {s.look.glyph}
                </b>
                <div class="setting-text">
                  <span>
                    <span class="mono">{l.host}</span>
                    <span class="sub"> · {s.look.name}</span>
                  </span>
                  {s.detail.map(d => (
                    <span key={d} class="sub">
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
    </SettingRow>
  )
}
