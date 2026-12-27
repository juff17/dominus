import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ask, call, enc, guardLeaving, messageOf, say, useApi, useOnce, useSetting } from '../api.ts'
import { useAdjust } from '../effects.ts'
import { Banner, CloseButton, RemoveButton } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { Empty, ICON, Icon, Search, Switch, autoFocus } from '../ui.tsx'
import { type Draft, type DraftVariable, type Environment, type Environments, type Quick, addressOf, blankVariable, bodyOf, draftOf, flipped, isChanged, keptIn, matching, quickBody, renamed, secretsOf } from './environment-model.ts'

const PATH = '/v1/environments'
const text = (e: Event): string => (e.target as HTMLInputElement | HTMLTextAreaElement).value

export function EnvironmentsPanel() {
  const { data, error, reload } = useApi<Environments>(PATH)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const list = data?.environments ?? []
  const saved = list.find(e => e.id === draft?.id) ?? null
  const isDirty = !!draft && isChanged(draft, saved)

  useAdjust(() => {
    if (data && !draft && list[0]) setDraft(draftOf(list[0]))
  }, [data])
  useEffect(() => {
    guardLeaving(isDirty ? () => ask('Leave without saving this environment?', 'Discard changes', true) : null)
    return () => guardLeaving(null)
  }, [isDirty])

  if (!data) return error ? <ReadError isBare what="the environments" why={error} /> : <Empty>Reading the environments…</Empty>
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
    say({ isOk: true, message: `Saved ${r.body.name}` })
    setDraft(draftOf(r.body))
    reload()
  }
  const remove = async () => {
    if (!draft) return
    if (draft.id) {
      if (!(await ask(`Remove ${saved?.name ?? 'this environment'} and its secrets? Agents already using them keep them until they end.`, 'Remove', true))) return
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
    <div data-testid="environments" class="envs-all">
      <Banner tone={data.store === 'file' ? Tone.Warn : Tone.Quiet}>
        <b>How secrets are protected</b>
        <br />
        {keptIn(data)}
        <br />
        Secrets stay out of the chat, but a script or screenshot can still leak one. Use test accounts.
      </Banner>
      <div class="envs">
        <div class="envs-list">
          {list.length > 0 && <Search label="Filter environments" value={q} onInput={setQ} />}
          <div>
            {matching(list, q).map(e => (
              <button type="button" key={e.id} class="link side-row line plain" aria-current={e.id === draft?.id ? 'true' : undefined} title={e.name} onClick={() => void open(e)}>
                <span class="ellipsis">{e.name}</span>
              </button>
            ))}
            {list.length > 0 && !matching(list, q).length && <Empty isSmall>No environment matches “{q}”.</Empty>}
          </div>
          <button type="button" class="b b-line" disabled={isNew} onClick={() => void open(null)}>
            <Icon d={ICON.plus} size={14} width={2} />
            Add an environment
          </button>
        </div>
        {draft ? (
          <Editor key={draft.id ?? 'new'} draft={draft} set={setDraft} busy={busy} isDirty={isDirty} save={() => void save()} remove={() => void remove()} />
        ) : (
          <Empty isSmall>No environments yet. Add one to give agents a URL, a login and instructions.</Empty>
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
      <div class="envs-name">
        <label>
          <span class="lbl">Nickname</span>
          <input class="field" maxLength={40} ref={draft.id ? undefined : autoFocus} placeholder="QA" value={draft.name} onInput={e => set({ ...draft, name: text(e) })} />
        </label>
        <span class="sub">The name in the menu</span>
        <span class="grow" />
        <button type="button" class="b b-danger" disabled={busy} onClick={remove}>
          {draft.id ? 'Remove environment' : 'Discard'}
        </button>
      </div>
      <section>
        <h3 class="sect">Variables</h3>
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
        <div class="envs-add">
          <button type="button" class="b b-line" onClick={() => set({ ...draft, variables: [...draft.variables, blankVariable()] })}>
            <Icon d={ICON.plus} size={14} width={2} />
            Add a variable
          </button>
          <span class="sub">Agents can read every value that isn’t marked secret</span>
        </div>
      </section>
      <label>
        <b class="sect">Instructions</b>
        <span class="sub">Given to every agent that uses this environment</span>
        <textarea class="textarea" rows={4} maxLength={4000} placeholder="Optional" value={draft.instructions} onInput={e => set({ ...draft, instructions: text(e) })} />
      </label>
      <button type="submit" class="b b-fill" disabled={busy || !isDirty || !draft.name.trim()}>
        {busy ? 'Saving…' : 'Save'}
      </button>
    </form>
  )
}

function VariableRow({ v, set, remove }: { v: DraftVariable; set: (v: DraftVariable) => void; remove: () => void }) {
  const name = v.name || 'the new variable'
  return (
    <>
      <input aria-label="Variable name" class="field mono" spellcheck={false} placeholder="URL" value={v.name} onInput={e => set(renamed(v, text(e)))} />
      {v.isSecret && v.value === null ? (
        <span class="envs-value">
          <span class="field grow" title="Saved, never shown again">
            <span class="ellipsis">Saved, never shown again</span>
          </span>
          <button type="button" class="b b-line" aria-label={`Replace ${name}`} onClick={() => set({ ...v, value: '' })}>
            Replace
          </button>
        </span>
      ) : (
        <span class="envs-value">
          {v.isSecret ? (
            <input type="password" aria-label={`Value of ${name}`} class="field mono grow" autocomplete="off" value={v.value ?? ''} onInput={e => set({ ...v, value: text(e) })} />
          ) : (
            <input aria-label={`Value of ${name}`} class="field mono grow" autocomplete="off" spellcheck={false} placeholder="https://example.com" value={v.value ?? ''} onInput={e => set({ ...v, value: text(e) })} />
          )}
          {v.isSecret && v.isSaved && (
            <button type="button" class="b b-line" aria-label={`Keep the saved ${name}`} onClick={() => set({ ...v, value: null })}>
              Keep saved
            </button>
          )}
        </span>
      )}
      <Switch label={`${name} is a secret`} on={v.isSecret} onChange={() => set(flipped(v))} />
      <RemoveButton isSmall label={`Remove ${name}`} onClick={remove} />
    </>
  )
}

export function useEnvironments(): { list: Environment[]; isLoaded: boolean; isAllowed: boolean; leavesSandbox: boolean; add: (e: Environment) => void } {
  const { data, reload } = useApi<Environments>(PATH)
  const [made, setMade] = useState<Environment | null>(null)
  const mode = useSetting('sandbox.agents')
  const isSandboxed = useSetting('tickets.sandbox')
  useAdjust(() => setMade(null), [data])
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
  useLayoutEffect(() => {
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
          <CloseButton label={`Don’t use ${picked.name}`} onClick={() => set('')} />
        </div>
      ) : (
        <button type="button" class="b b-line" disabled={!isAllowed} title={isAllowed ? undefined : 'Environments don’t work in the sandbox yet, and Settings › General › Sandbox runs every agent in it'} onClick={open}>
          <Icon d={ICON.plus} size={14} width={2} />
          Add an environment
        </button>
      )}
    </div>
  )
}

function EnvironmentList({ list, value, pick, create, shut }: { list: readonly Environment[]; value: string; pick: (id: string) => void; create: () => void; shut: () => void }) {
  const [q, setQ] = useState('')
  const shown = matching(list, q, addressOf)
  const onEscape = closeOnEscape(shut)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && shown.length === 1) pick(shown[0].id)
    else onEscape(e)
  }
  return (
    <fieldset aria-label="Pick an environment" class="env-panel" onKeyDown={onKeyDown}>
      <div class="env-find">
        <Search label="Filter environments" value={q} onInput={setQ} />
      </div>
      <div class="env-list">
        {shown.map(e => (
          <button type="button" key={e.id} class="menu-opt" aria-pressed={e.id === value} title={[e.name, addressOf(e)].filter(Boolean).join(' · ')} onClick={() => pick(e.id)}>
            <span class="ellipsis env-option">{e.name}</span>
            <span class="mono sub ellipsis">{addressOf(e)}</span>
          </button>
        ))}
        {!shown.length && <Empty isSmall>No environment matches “{q}”.</Empty>}
      </div>
      <div class="env-foot">
        <button type="button" class="b b-line" onClick={create}>
          <Icon d={ICON.plus} size={14} width={2} />
          Add an environment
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
      if (!res.isOk) return say(res)
      say({ isOk: true, message: `Saved ${r.body.name}` })
      saved(r.body)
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
        <span class="lbl">Name</span>
        <input class="field" autocomplete="off" spellcheck={false} maxLength={40} placeholder="QA" value={quick.name} onInput={change('name')} />
      </label>
      <label>
        <span class="lbl">URL</span>
        <input class="field" autocomplete="off" spellcheck={false} placeholder="https://qa.example.com" value={quick.url} onInput={change('url')} />
      </label>
      {hasLogin && (
        <>
          <label>
            <span class="lbl">Username</span>
            <input class="field" autocomplete="off" spellcheck={false} value={quick.username} onInput={change('username')} />
          </label>
          <label>
            <span class="lbl">Password, saved as a secret</span>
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
        <button type="submit" class="b b-fill" disabled={busy || !quick.name.trim()}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  )
}
