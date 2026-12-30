import { useState } from 'preact/hooks'
import { JIRA_CLASSIC, JIRA_SCOPES, JIRA_TOKEN_PAGE } from '../../../../backend/settings/scopes.ts'
import { D, ask, call, messageOf, opened, say, useApi } from '../api.ts'
import { useAdjust } from '../effects.ts'
import { Banner } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { Chevron, ICON, Icon } from '../icons.tsx'
import { Pick } from '../ui.tsx'
import { forgetBoards } from './boardpicker.tsx'
import { SettingRow } from './settingrow.tsx'
import { Button } from '../button.tsx'

export const Field = { Site: 'site', Email: 'email', Kind: 'kind', Token: 'token' } as const
export type Field = (typeof Field)[keyof typeof Field]
const EnvStore = { Keyring: 'keyring', File: 'file', Env: 'env', None: 'none' } as const
type EnvStore = (typeof EnvStore)[keyof typeof EnvStore]
export const TokenKind = { Scoped: 'scoped', Classic: 'classic' } as const
export type TokenKind = (typeof TokenKind)[keyof typeof TokenKind]
export type JiraLogin = { file: string; site: string; email: string; kind: TokenKind; isTokenSet: boolean; fromEnv: Field[]; store: EnvStore; hasKeyring: boolean; name?: string | null }

function storeNote(d: Pick<JiraLogin, 'store' | 'hasKeyring' | 'file'>): { text: string; isWarning: boolean } | null {
  if (d.store === EnvStore.Keyring) return { text: 'Kept in your system keyring.', isWarning: false }
  if (d.store !== EnvStore.File) return null
  if (d.hasKeyring) return { text: `Kept as plain text in ${d.file}. Move it to your system keyring to keep it out of the file.`, isWarning: true }
  return { text: `Kept as plain text in ${d.file}: this system has no keyring Dominus can use. Run ./install.sh again to add one, then paste the token again.`, isWarning: true }
}

const ENV_NAME: Record<Field, string> = { site: 'JIRA_SITE', email: 'JIRA_EMAIL', kind: 'JIRA_TOKEN_KIND', token: 'JIRA_API_TOKEN' }

function changesOf(now: JiraLogin, draft: { site: string; email: string; kind: TokenKind; token: string }): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {}
  if (draft.site.trim() !== now.site) out.site = draft.site.trim()
  if (draft.email.trim() !== now.email) out.email = draft.email.trim()
  if (draft.kind !== now.kind) out.kind = draft.kind
  if (draft.token.trim()) out.token = draft.token.trim()
  for (const f of now.fromEnv) delete out[f]
  return out
}

export function JiraLoginRow({ label, sub }: { label: string; sub: string }) {
  const { data, error, reload } = useApi<JiraLogin>('/v1/jira')
  const [site, setSite] = useState('')
  const [email, setEmail] = useState('')
  const [kind, setKind] = useState<TokenKind>('scoped')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [isListed, setListed] = useState(false)
  useAdjust(() => {
    if (!data) return
    setSite(data.site)
    setEmail(data.email)
    setKind(data.kind)
  }, [data?.site, data?.email, data?.kind])
  if (!data)
    return (
      <SettingRow isStacked data={{ 'data-setting-fact': 'jira-login' }} label={label} sub={sub}>
        {error ? <ReadError isBare what="the Jira login" why={error} /> : <span class="sub">Reading the Jira login…</span>}
      </SettingRow>
    )
  const changes = changesOf(data, { site, email, kind, token })
  const stored = storeNote(data)
  const dirty = Object.keys(changes).length > 0
  const env = (f: Field) => data.fromEnv.includes(f)
  const envNote = (f: Field) =>
    env(f) && (
      <span class="sub" data-jira-env={f}>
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
    say({ isOk: true, message: name ? `${done} Jira knows you as ${name}.` : done })
    setToken('')
    forgetBoards()
    reload()
    return true
  }
  const save = () => void put(changes, 'Saved the Jira login.')
  const seal = async () => {
    setBusy(true)
    const res = messageOf(await call<JiraLogin>('POST', '/v1/jira/keyring'))
    setBusy(false)
    say(res.isOk ? { isOk: true, message: 'The token is in your system keyring now' } : res)
    reload()
  }
  const clear = async (f: Field) => {
    const what = f === Field.Token ? 'the API token' : `the ${f}`
    if (!(await ask(`Clear ${what}? Tickets stops reading the board until it’s set again.`, 'Clear', true))) return
    await put({ [f]: null }, `Cleared ${what}.`)
  }
  const clearer = (f: Field) => (
    <Button disabled={busy} onClick={() => void clear(f)}>
      Clear
    </Button>
  )
  const input = (f: 'site' | 'email', value: string, set: (v: string) => void, placeholder: string) => (
    <div class="jira-value">
      <div class="jira-typed">
        <input aria-label={f === Field.Site ? 'Jira site' : 'Jira email'} class="field mono" disabled={env(f)} placeholder={placeholder} value={value} onInput={e => set((e.target as HTMLInputElement).value)} />
        {!env(f) && data[f] && clearer(f)}
      </div>
      {envNote(f)}
    </div>
  )
  return (
    <SettingRow
      isStacked
      data={{ 'data-setting-fact': 'jira-login' }}
      label={label}
      sub={
        <>
          {sub} <span class="mono">{data.file}</span>
        </>
      }
    >
      <form
        class="jira-form"
        onSubmit={e => {
          e.preventDefault()
          if (dirty) save()
        }}
      >
        <span class="lbl">Site</span>
        {input(Field.Site, site, setSite, 'https://<site>.atlassian.net')}
        <span class="lbl">Email</span>
        {input(Field.Email, email, setEmail, 'you@company.com')}
        <span class="lbl">Token kind</span>
        <div class="jira-value">
          {env(Field.Kind) ? <span class="mono">{data.kind}</span> : <Pick label="Token kind" value={kind} options={[TokenKind.Scoped, TokenKind.Classic] as const} onChange={setKind} />}
          {envNote(Field.Kind)}
        </div>
        <span class="lbl">API token</span>
        <div class="jira-value">
          <div class="jira-typed">
            <input
              aria-label="Jira API token"
              type="password"
              autocomplete="off"
              class="field mono"
              disabled={env(Field.Token)}
              placeholder={data.isTokenSet ? 'set: paste a new one to replace it' : 'not set: paste the token'}
              value={token}
              onInput={e => setToken((e.target as HTMLInputElement).value)}
            />
            {!env(Field.Token) && data.isTokenSet && clearer(Field.Token)}
          </div>
          <span class="sub" data-jira-token={data.isTokenSet ? 'set' : 'unset'}>
            {data.isTokenSet ? 'A token is set. It is never shown.' : 'No token set.'}
          </span>
          {stored && (
            <span class="sub" data-jira-store={data.store}>
              {stored.isWarning ? <Banner tone={Tone.Warn}>{stored.text}</Banner> : stored.text}
            </span>
          )}
          {data.store === EnvStore.File && data.hasKeyring && !env(Field.Token) && (
            <Button disabled={busy} onClick={() => void seal()}>
              Move to keyring
            </Button>
          )}
          {envNote(Field.Token)}
        </div>
        <Button kind="main" isSubmit disabled={!dirty || busy}>
          {busy ? 'Checking with Jira…' : 'Check and save'}
        </Button>
      </form>
      <details class="jira-scopes" onToggle={e => setListed(e.currentTarget.open)}>
        <summary class="sub">
          <Chevron isShut={!isListed} size={12} />
          The scopes to tick on the token
        </summary>
        <div class="panel">
          <span>
            Make it at{' '}
            <button type="button" class="text-link mono" onClick={() => void D().open.url(JIRA_TOKEN_PAGE).then(opened)}>
              {JIRA_TOKEN_PAGE} <Icon d={ICON.external} size={12} width={2.2} />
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
    </SettingRow>
  )
}
