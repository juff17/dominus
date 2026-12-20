import { useEffect, useRef, useState } from 'preact/hooks'
import { ask, call, enc, guardLeaving, messageOf, say, useApi, useOnce, useSetting } from '../api.ts'
import { ICON, Icon, Switch, autoFocus } from '../ui.tsx'
import { type Draft, type DraftVariable, type Environment, type Environments, type Quick, addressOf, blankVariable, bodyOf, draftOf, flipped, isChanged, keptIn, matching, quickBody, renamed, secretsOf } from './environment-model.ts'

const PATH = '/v1/environments'
const text = (e: Event): string => (e.target as HTMLInputElement | HTMLTextAreaElement).value

export function EnvironmentsPanel() {
  const { data, reload } = useApi<Environments>(PATH)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const list = data?.environments ?? []
  const saved = list.find(e => e.id === draft?.id) ?? null
  const isDirty = !!draft && isChanged(draft, saved)

  useEffect(() => {
    if (data && !draft && list[0]) setDraft(draftOf(list[0]))
  }, [data])
  useEffect(() => {
    guardLeaving(isDirty ? () => ask('Leave without saving this environment?', 'Discard changes', true) : null)
    return () => guardLeaving(null)
  }, [isDirty])

  if (!data) return null
  const open = async (e: Environment | null) => {
    if (isDirty && !(await ask('Open another without saving this environment?', 'Discard changes', true))) return
    setDraft(draftOf(e))
  }
  const save = async () => {
    if (!draft || busy) return
    setBusy(true)
    const r = await call<Environment>(draft.id ? 'PUT' : 'POST', draft.id ? `${PATH}/${enc(draft.id)}` : PATH, bodyOf(draft))
    setBusy(false)
    const res = messageOf(r)
    if (!res.isOk) {
      say(res)
      return
    }
    say({ isOk: true, message: `Saved ${r.body.name}.` })
    setDraft(draftOf(r.body))
    reload()
  }
  const remove = async () => {
    if (!draft) return
    if (draft.id) {
      if (!(await ask(`Delete ${saved?.name ?? 'this environment'} and its secrets? Testers already running keep them until they end.`, 'Delete', true))) return
      setBusy(true)
      const res = messageOf(await call('DELETE', `${PATH}/${enc(draft.id)}`))
      setBusy(false)
      if (!res.isOk) {
        say(res)
        return
      }
      reload()
    }
    const next = list.find(e => e.id !== draft.id)
    setDraft(next ? draftOf(next) : null)
  }
  const isNew = !!draft && !draft.id
  return (
    <div data-testid="environments" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div class="note" style={{ alignSelf: 'stretch', marginTop: 0, padding: '8px 12px', fontSize: 'var(--text-sm)' }}>
        <b>How secrets are protected</b>
        <br />
        {keptIn(data)}
        <br />
        Secrets stay out of the chat, but a script or screenshot can still leak one. Use test accounts.
      </div>
      <div class="envs">
        <div class="envs-list">
          {list.length > 0 && <input aria-label="Find an environment" placeholder="Find an environment" class="field" value={q} onInput={e => setQ(text(e))} />}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {matching(list, q).map(e => (
              <button type="button" key={e.id} class="link envs-item ellipsis" aria-current={e.id === draft?.id ? 'true' : undefined} title={e.name} onClick={() => void open(e)}>
                {e.name}
              </button>
            ))}
            {list.length > 0 && !matching(list, q).length && (
              <span class="sub" style={{ padding: '6px 10px', fontSize: 'var(--text-sm)' }}>
                No environment has that name
              </span>
            )}
          </div>
          <button type="button" class="b b-accent" disabled={isNew} onClick={() => void open(null)}>
            + New environment
          </button>
        </div>
        {draft ? (
          <Editor key={draft.id ?? 'new'} draft={draft} set={setDraft} busy={busy} isDirty={isDirty} save={() => void save()} remove={() => void remove()} />
        ) : (
          <span class="sub" style={{ flex: 1, padding: 8 }}>
            No environments yet. Add one to give testers a URL, a login and instructions.
          </span>
        )}
      </div>
    </div>
  )
}

type EditorProps = { draft: Draft; set: (d: Draft) => void; busy: boolean; isDirty: boolean; save: () => void; remove: () => void }

function Editor({ draft, set, busy, isDirty, save, remove }: EditorProps) {
  const change = (key: number, next: DraftVariable) => set({ ...draft, variables: draft.variables.map(v => (v.key === key ? next : v)) })
  return (
    <form
      class="envs-form"
      aria-label={draft.name || 'New environment'}
      onSubmit={e => {
        e.preventDefault()
        if (isDirty) save()
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <label style={{ width: 200, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span class="lbl">Nickname</span>
          <input class="field" maxLength={40} ref={draft.id ? undefined : autoFocus} placeholder="QA" value={draft.name} onInput={e => set({ ...draft, name: text(e) })} />
        </label>
        <span class="sub" style={{ paddingBottom: 7, fontSize: 'var(--text-sm)' }}>
          The name in the menu
        </span>
        <span class="grow" />
        <button type="button" class="b b-danger" style={{ height: 32 }} disabled={busy} onClick={remove}>
          {draft.id ? 'Delete environment' : 'Discard'}
        </button>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h3 style={{ fontSize: 'var(--text-md)' }}>Variables</h3>
        {draft.variables.length > 0 && (
          <div class="envs-vars">
            <span class="lbl">Name</span>
            <span class="lbl">Value</span>
            <span class="lbl">Secret</span>
            <span />
            {draft.variables.map(v => (
              <VariableRow key={v.key} v={v} set={next => change(v.key, next)} remove={() => set({ ...draft, variables: draft.variables.filter(x => x.key !== v.key) })} />
            ))}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" class="b b-line" onClick={() => set({ ...draft, variables: [...draft.variables, blankVariable()] })}>
            + Add variable
          </button>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            Agents can read every value that isn't marked secret
          </span>
        </div>
      </div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <b style={{ fontWeight: 600 }}>Instructions</b>
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          Added to the prompt of every tester started with this environment
        </span>
        <textarea class="textarea" rows={4} maxLength={4000} placeholder="Optional" value={draft.instructions} onInput={e => set({ ...draft, instructions: text(e) })} />
      </label>
      <div>
        <button type="submit" class="b b-fill b-big" disabled={busy || !isDirty || !draft.name.trim()}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  )
}

function VariableRow({ v, set, remove }: { v: DraftVariable; set: (v: DraftVariable) => void; remove: () => void }) {
  const name = v.name || 'the new variable'
  return (
    <>
      <input aria-label="Variable name" class="field mono" spellcheck={false} placeholder="URL" value={v.name} onInput={e => set(renamed(v, text(e)))} />
      {v.isSecret && v.value === null ? (
        <span style={{ display: 'flex', gap: 8, minWidth: 0 }}>
          <span class="field grow sub" title="Saved, never shown again" style={{ minWidth: 0, fontSize: 'var(--text-sm)' }}>
            <span class="ellipsis">Saved, never shown again</span>
          </span>
          <button type="button" class="b b-line" aria-label={`Replace ${name}`} style={{ height: 32 }} onClick={() => set({ ...v, value: '' })}>
            Replace
          </button>
        </span>
      ) : (
        <span style={{ display: 'flex', gap: 8, minWidth: 0 }}>
          {v.isSecret ? (
            <input type="password" aria-label={`Value of ${name}`} class="field mono grow" autocomplete="off" value={v.value ?? ''} onInput={e => set({ ...v, value: text(e) })} />
          ) : (
            <input aria-label={`Value of ${name}`} class="field mono grow" autocomplete="off" spellcheck={false} placeholder="https://example.com" value={v.value ?? ''} onInput={e => set({ ...v, value: text(e) })} />
          )}
          {v.isSecret && v.isSaved && (
            <button type="button" class="b b-line" aria-label={`Keep the saved ${name}`} style={{ height: 32 }} onClick={() => set({ ...v, value: null })}>
              Keep saved
            </button>
          )}
        </span>
      )}
      <Switch label={`${name} is a secret`} on={v.isSecret} onChange={() => set(flipped(v))} />
      <button type="button" class="icon-btn" aria-label={`Remove ${name}`} onClick={remove}>
        ×
      </button>
    </>
  )
}

export function useEnvironments(): { list: Environment[]; isLoaded: boolean; isAllowed: boolean; leavesSandbox: boolean; add: (e: Environment) => void } {
  const { data, reload } = useApi<Environments>(PATH)
  const [made, setMade] = useState<Environment | null>(null)
  const mode = useSetting('sandbox.agents')
  const isSandboxed = useSetting('tickets.sandbox')
  useEffect(() => setMade(null), [data])
  const saved = data?.environments ?? []
  const list = made && !saved.some(e => e.id === made.id) ? [...saved, made] : saved
  const add = (e: Environment) => {
    setMade(e)
    reload()
  }
  return { list, isLoaded: !!data, isAllowed: mode !== 'all', leavesSandbox: mode === 'each' && isSandboxed === true, add }
}

const View = { Shut: 'shut', List: 'list', New: 'new' } as const
type View = (typeof View)[keyof typeof View]
const closeOnEscape = (shut: () => void) => (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return
  e.stopPropagation()
  shut()
}
type PickerProps = { environments: ReturnType<typeof useEnvironments>; value: string; set: (id: string) => void }

export function EnvironmentPicker({ environments, value, set }: PickerProps) {
  const { list, isAllowed, leavesSandbox, add } = environments
  const [view, setView] = useState<View>(View.Shut)
  const box = useRef<HTMLDivElement>(null)
  const isFirst = useRef(true)
  const picked = list.find(e => e.id === value)
  useEffect(() => {
    if (isFirst.current) {
      isFirst.current = false
      return
    }
    box.current?.scrollIntoView({ block: 'nearest' })
    box.current?.querySelector<HTMLElement>('input, button')?.focus()
  }, [view, value])
  const open = () => setView(list.length ? View.List : View.New)
  const shut = () => setView(View.Shut)
  const pick = (id: string) => {
    set(id)
    shut()
  }
  return (
    <div ref={box}>
      {view === View.List ? (
        <EnvironmentList list={list} value={value} pick={pick} create={() => setView(View.New)} shut={shut} />
      ) : view === View.New ? (
        <NewEnvironment
          shut={shut}
          saved={e => {
            add(e)
            pick(e.id)
          }}
        />
      ) : picked ? (
        <div class="env-picked" data-environment={picked.name}>
          <button type="button" class="env-change" aria-label={`Change the environment, ${picked.name}`} title={addressOf(picked)} onClick={open}>
            <b class="ellipsis">{picked.name}</b>
            <span class="sub ellipsis">{[addressOf(picked), secretsOf(picked)].filter(Boolean).join(' · ')}</span>
            {leavesSandbox && <span class="sub">Runs outside the sandbox</span>}
          </button>
          <button type="button" class="icon-btn" aria-label={`Don’t use ${picked.name}`} onClick={() => set('')}>
            ×
          </button>
        </div>
      ) : (
        <button type="button" class="env-add" disabled={!isAllowed} title={isAllowed ? undefined : 'Environments don’t work in the sandbox yet, and Settings › General › Sandbox runs every agent in it'} onClick={open}>
          <Icon d={ICON.plus} size={12} width={2.2} />
          Add an environment
        </button>
      )}
    </div>
  )
}

function EnvironmentList({ list, value, pick, create, shut }: { list: readonly Environment[]; value: string; pick: (id: string) => void; create: () => void; shut: () => void }) {
  const [q, setQ] = useState('')
  const shown = matching(list, q, addressOf)
  return (
    <fieldset aria-label="Pick an environment" class="env-panel" onKeyDown={closeOnEscape(shut)}>
      <input aria-label="Find an environment" placeholder="Find an environment" class="menu-find" value={q} onInput={e => setQ(text(e))} onKeyDown={e => e.key === 'Enter' && shown.length === 1 && pick(shown[0].id)} />
      <div class="env-list">
        {shown.map(e => (
          <button type="button" key={e.id} class="menu-opt" aria-pressed={e.id === value} title={[e.name, addressOf(e)].filter(Boolean).join(' · ')} onClick={() => pick(e.id)}>
            <span class="ellipsis" style={{ width: 82, flexShrink: 0 }}>
              {e.name}
            </span>
            <span class="mono sub ellipsis">{addressOf(e)}</span>
          </button>
        ))}
        {!shown.length && (
          <span class="sub" style={{ padding: 8, fontSize: 'var(--text-sm)' }}>
            No environment has that name
          </span>
        )}
      </div>
      <div class="env-foot">
        <button type="button" class="menu-opt" style={{ color: 'var(--accent)' }} onClick={create}>
          + New environment
        </button>
        <span class="grow" />
        <button type="button" class="link quiet-link sub" onClick={shut}>
          Cancel
        </button>
      </div>
    </fieldset>
  )
}

function NewEnvironment({ saved, shut }: { saved: (e: Environment) => void; shut: () => void }) {
  const [quick, setQuick] = useState<Quick>({ name: '', url: '', username: '', password: '' })
  const [hasLogin, setHasLogin] = useState(false)
  const [busy, once] = useOnce()
  const save = () =>
    void once(async () => {
      const r = await call<Environment>('POST', PATH, quickBody(quick))
      const res = messageOf(r)
      if (res.isOk) saved(r.body)
      else say(res)
    })
  const change = (key: keyof Quick) => (e: Event) => setQuick({ ...quick, [key]: text(e) })
  return (
    <form
      aria-label="New environment"
      class="env-panel env-new"
      onKeyDown={closeOnEscape(shut)}
      onSubmit={e => {
        e.preventDefault()
        if (quick.name.trim()) save()
      }}
    >
      <label>
        <span class="sub">Name</span>
        <input class="field" autocomplete="off" spellcheck={false} maxLength={40} placeholder="QA" value={quick.name} onInput={change('name')} />
      </label>
      <label>
        <span class="sub">URL</span>
        <input class="field" autocomplete="off" spellcheck={false} placeholder="https://qa.example.com" value={quick.url} onInput={change('url')} />
      </label>
      {hasLogin && (
        <>
          <label>
            <span class="sub">Username</span>
            <input class="field" autocomplete="off" spellcheck={false} value={quick.username} onInput={change('username')} />
          </label>
          <label>
            <span class="sub">Password, saved as a secret</span>
            <input class="field" type="password" autocomplete="off" value={quick.password} onInput={change('password')} />
          </label>
        </>
      )}
      <div class="env-foot">
        {!hasLogin && (
          <button type="button" class="link quiet-link sub" onClick={() => setHasLogin(true)}>
            Add a login
          </button>
        )}
        <span class="grow" />
        <button type="button" class="b b-line" onClick={shut}>
          Cancel
        </button>
        <button type="submit" class="b b-accent" disabled={busy || !quick.name.trim()}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  )
}
