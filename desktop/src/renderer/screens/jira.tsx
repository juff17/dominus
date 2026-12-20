import { useEffect, useState } from 'preact/hooks'
import { JIRA_CLASSIC, JIRA_SCOPES, JIRA_TOKEN_PAGE } from '../../../../backend/settings/scopes.ts'
import { D, ask, call, messageOf, opened, say, useApi } from '../api.ts'
import { Pick } from '../ui.tsx'

export const Field = { Site: 'site', Email: 'email', Kind: 'kind', Token: 'token' } as const
export type Field = (typeof Field)[keyof typeof Field]
const EnvStore = { Keyring: 'keyring', File: 'file', Env: 'env', None: 'none' } as const
type EnvStore = (typeof EnvStore)[keyof typeof EnvStore]
export const TokenKind = { Scoped: 'scoped', Classic: 'classic' } as const
export type TokenKind = (typeof TokenKind)[keyof typeof TokenKind]
export type JiraLogin = { file: string; site: string; email: string; kind: TokenKind; isTokenSet: boolean; fromEnv: Field[]; store: EnvStore; hasKeyring: boolean; name?: string | null }

export function storeNote(d: Pick<JiraLogin, 'store' | 'hasKeyring' | 'file'>): { text: string; isWarning: boolean } | null {
  if (d.store === EnvStore.Keyring) return { text: 'Kept in your system keyring.', isWarning: false }
  if (d.store !== EnvStore.File) return null
  if (d.hasKeyring) return { text: `Kept as plain text in ${d.file}. Move it to your system keyring to keep it out of the file.`, isWarning: true }
  return { text: `Kept as plain text in ${d.file}: this system has no keyring Dominus can use. Run ./install.sh again to add one, then paste the token again.`, isWarning: true }
}

const ENV_NAME: Record<Field, string> = { site: 'JIRA_SITE', email: 'JIRA_EMAIL', kind: 'JIRA_TOKEN_KIND', token: 'JIRA_API_TOKEN' }

export function changesOf(now: JiraLogin, draft: { site: string; email: string; kind: TokenKind; token: string }): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {}
  if (draft.site.trim() !== now.site) out.site = draft.site.trim()
  if (draft.email.trim() !== now.email) out.email = draft.email.trim()
  if (draft.kind !== now.kind) out.kind = draft.kind
  if (draft.token.trim()) out.token = draft.token.trim()
  for (const f of now.fromEnv) delete out[f]
  return out
}

const row = { display: 'grid', gridTemplateColumns: '120px minmax(0, 1fr)', gap: 12, alignItems: 'center' } as const

export function JiraLoginRow({ label, sub }: { label: string; sub: string }) {
  const { data, reload } = useApi<JiraLogin>('/v1/jira')
  const [site, setSite] = useState('')
  const [email, setEmail] = useState('')
  const [kind, setKind] = useState<TokenKind>('scoped')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!data) return
    setSite(data.site)
    setEmail(data.email)
    setKind(data.kind)
  }, [data?.site, data?.email, data?.kind])
  if (!data) return null
  const changes = changesOf(data, { site, email, kind, token })
  const stored = storeNote(data)
  const dirty = Object.keys(changes).length > 0
  const env = (f: Field) => data.fromEnv.includes(f)
  const envNote = (f: Field) =>
    env(f) && (
      <span class="sub" data-jira-env={f} style={{ fontSize: 'var(--text-sm)' }}>
        set in the environment as <span class="mono">{ENV_NAME[f]}</span>, which wins over .env
      </span>
    )
  const put = async (body: Partial<Record<Field, string | null>>, done: string): Promise<boolean> => {
    setBusy(true)
    const r = await call<JiraLogin>('PUT', '/v1/jira', body)
    setBusy(false)
    const res = messageOf(r)
    if (!res.isOk) {
      say(res)
      return false
    }
    const name = (r.body as JiraLogin | null)?.name
    say({ isOk: true, message: name ? `Jira accepted it: you are ${name}. Saved.` : done })
    setToken('')
    reload()
    return true
  }
  const save = () => void put(changes, 'Saved.')
  const seal = async () => {
    setBusy(true)
    const res = messageOf(await call<JiraLogin>('POST', '/v1/jira/keyring'))
    setBusy(false)
    say(res.isOk ? { isOk: true, message: 'The token is in your system keyring now.' } : res)
    reload()
  }
  const clear = async (f: Field) => {
    const what = f === Field.Token ? 'the API token' : `the ${f}`
    if (!(await ask(`Clear ${what}? Tickets stops reading the board until it's set again.`, 'Clear', true))) return
    await put({ [f]: null }, `Cleared ${what}.`)
  }
  const input = (f: 'site' | 'email', value: string, set: (v: string) => void, placeholder: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <input aria-label={f === Field.Site ? 'Jira site' : 'Jira email'} class="field mono" disabled={env(f)} placeholder={placeholder} value={value} onInput={e => set((e.target as HTMLInputElement).value)} style={{ width: 320, outline: 'none', fontSize: 'var(--text-sm)' }} />
        {!env(f) && data[f] && (
          <button type="button" class="b b-line" disabled={busy} onClick={() => void clear(f)}>
            Clear
          </button>
        )}
      </div>
      {envNote(f)}
    </div>
  )
  return (
    <section data-setting-fact="jira-login" aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 0', borderBottom: '1px solid var(--hairline)' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <b style={{ fontWeight: 600 }}>{label}</b>
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          {sub} <span class="mono">{data.file}</span>
        </span>
      </div>
      <form
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        onSubmit={e => {
          e.preventDefault()
          if (dirty) save()
        }}
      >
        <div style={row}>
          <span>Site</span>
          {input(Field.Site, site, setSite, 'https://<site>.atlassian.net')}
        </div>
        <div style={row}>
          <span>Email</span>
          {input(Field.Email, email, setEmail, 'you@company.com')}
        </div>
        <div style={row}>
          <span>Token kind</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {env(Field.Kind) ? <span class="mono">{data.kind}</span> : <Pick label="Token kind" value={kind} options={[TokenKind.Scoped, TokenKind.Classic] as const} onChange={setKind} />}
            {envNote(Field.Kind)}
          </div>
        </div>
        <div style={row}>
          <span>API token</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                aria-label="Jira API token"
                type="password"
                autocomplete="off"
                class="field mono"
                disabled={env(Field.Token)}
                placeholder={data.isTokenSet ? 'set: paste a new one to replace it' : 'not set: paste the token'}
                value={token}
                onInput={e => setToken((e.target as HTMLInputElement).value)}
                style={{ width: 320, outline: 'none', fontSize: 'var(--text-sm)' }}
              />
              {!env(Field.Token) && data.isTokenSet && (
                <button type="button" class="b b-line" disabled={busy} onClick={() => void clear(Field.Token)}>
                  Clear
                </button>
              )}
            </div>
            <span class="sub" data-jira-token={data.isTokenSet ? 'set' : 'unset'} style={{ fontSize: 'var(--text-sm)' }}>
              {data.isTokenSet ? 'A token is set. It is never shown.' : 'No token set.'}
            </span>
            {stored && (
              <span class={stored.isWarning ? 'note' : 'sub'} data-jira-store={data.store} style={{ fontSize: 'var(--text-sm)' }}>
                {stored.text}
              </span>
            )}
            {data.store === EnvStore.File && data.hasKeyring && !env(Field.Token) && (
              <button type="button" class="b b-line" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => void seal()}>
                Move to keyring
              </button>
            )}
            {envNote(Field.Token)}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" class="b b-accent" disabled={!dirty || busy}>
            {busy ? 'Checking with Jira…' : 'Check and save'}
          </button>
        </div>
      </form>
      <details>
        <summary class="sub" style={{ cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
          The scopes to tick on the token
        </summary>
        <div class="card" style={{ marginTop: 8, gap: 4, fontSize: 'var(--text-sm)' }}>
          <span>
            Make it at{' '}
            <button type="button" class="link mono" onClick={() => void D().open.url(JIRA_TOKEN_PAGE).then(opened)}>
              {JIRA_TOKEN_PAGE}
            </button>{' '}
            as a token with scopes, and tick:
          </span>
          {JIRA_SCOPES.map(s => (
            <span key={s.scope} data-scope={s.scope}>
              <span class="mono">{s.scope}</span>
              {s.why && <span class="sub"> · {s.why}</span>}
            </span>
          ))}
          <span class="sub">{JIRA_CLASSIC}</span>
        </div>
      </details>
    </section>
  )
}
