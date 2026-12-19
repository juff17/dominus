import { useEffect, useRef, useState } from 'preact/hooks'
import { Screen, ask, call, enc, go, guardLeaving, messageOf, say, useApi, useSetting } from '../api.ts'
import { Chevron, Switch, autoFocus } from '../ui.tsx'
import { type Draft, type DraftVariable, type Environment, type Environments, addressOf, blankVariable, bodyOf, draftOf, flipped, isChanged, keptIn, matching, renamed, secretsOf } from './environment-model.ts'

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
      <div class="note" style={{ alignSelf: 'stretch', marginTop: 0, padding: '8px 12px', fontSize: 12 }}>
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
              <span class="sub" style={{ padding: '6px 10px', fontSize: 12 }}>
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
        <span class="sub" style={{ paddingBottom: 7, fontSize: 12 }}>
          The name in the menu
        </span>
        <span class="grow" />
        <button type="button" class="b b-danger" style={{ height: 32 }} disabled={busy} onClick={remove}>
          {draft.id ? 'Delete environment' : 'Discard'}
        </button>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h3 style={{ fontSize: 13 }}>Variables</h3>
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
          <span class="sub" style={{ fontSize: 12 }}>
            Agents can read every value that isn't marked secret
          </span>
        </div>
      </div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <b style={{ fontWeight: 600 }}>Instructions</b>
        <span class="sub" style={{ fontSize: 12 }}>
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
          <span class="field grow sub" title="Saved, never shown again" style={{ minWidth: 0, fontSize: 12 }}>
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

const editEnvironments = () => void go({ screen: Screen.Settings, id: 'environments' })

export function useEnvironments(): { list: Environment[]; isLoaded: boolean; isAllowed: boolean; leavesSandbox: boolean } {
  const { data } = useApi<Environments>(PATH)
  const mode = useSetting('sandbox.agents')
  const isSandboxed = useSetting('tickets.sandbox')
  return { list: data?.environments ?? [], isLoaded: !!data, isAllowed: mode !== 'all', leavesSandbox: mode === 'each' && isSandboxed === true }
}

export function EnvironmentFacts({ e, leavesSandbox }: { e: Environment; leavesSandbox: boolean }) {
  const facts = [secretsOf(e), leavesSandbox && 'runs outside the sandbox'].filter(Boolean).join(' · ')
  const address = addressOf(e)
  return (
    <span class="sub" data-environment={e.name} style={{ display: 'flex', gap: 5, minWidth: 0, fontSize: 11.5 }}>
      {address && (
        <span class="mono ellipsis" title={address}>
          {address}
        </span>
      )}
      <span style={{ whiteSpace: 'nowrap' }}>{address ? `· ${facts}` : facts}</span>
      <span class="grow" />
      <button type="button" class="link quiet-link" aria-label="Edit environments" onClick={editEnvironments}>
        Edit
      </button>
    </span>
  )
}

export function EnvironmentMenu({ list, isAllowed, value, set }: { list: readonly Environment[]; isAllowed: boolean; value: string; set: (id: string) => void }) {
  const [isOpen, setIsOpen] = useState(false)
  const [q, setQ] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const picked = list.find(e => e.id === value)
  const shut = () => {
    setIsOpen(false)
    setQ('')
  }
  useEffect(() => {
    if (!isOpen) return
    box.current?.showPopover()
    box.current?.querySelector<HTMLElement>('input, button')?.focus()
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node) && shut()
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [isOpen])
  const pick = (id: string) => {
    set(id)
    shut()
    button.current?.focus()
  }
  const shown = matching(list, q, addressOf)
  const none = !q.trim() && list.length > 0
  return (
    <>
      <button
        ref={button}
        type="button"
        class={`b env-pick ${picked ? 'b-accent' : 'b-line'}`}
        aria-label={picked ? `Test on ${picked.name}` : 'Test on'}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        disabled={!isAllowed}
        title={isAllowed ? picked?.name : 'Environments don’t work in the sandbox yet, and Settings › General › Sandbox runs every agent in it'}
        onClick={() => (isOpen ? shut() : setIsOpen(true))}
        style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '0 8px' }}
      >
        <span class="ellipsis" style={{ maxWidth: picked ? 42 : undefined }}>
          {picked?.name ?? 'Test on'}
        </span>
        <Chevron />
      </button>
      {isOpen && (
        <div
          ref={box}
          popover="manual"
          role="dialog"
          aria-label="Pick an environment"
          class="menu env-menu"
          onKeyDown={e => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            shut()
            button.current?.focus()
          }}
        >
          {list.length > 0 ? (
            <input
              aria-label="Find an environment"
              placeholder="Find an environment"
              class="menu-find"
              value={q}
              onInput={e => setQ(text(e))}
              onKeyDown={e => {
                if (e.key === 'Enter' && shown.length === 1) pick(shown[0].id)
              }}
            />
          ) : (
            <span class="sub" style={{ padding: '6px 8px', fontSize: 12 }}>
              No environments yet. Add one to give testers a URL and a login.
            </span>
          )}
          <div class="env-menu-list">
            {none && <Option name="None" address="" isOn={!picked} pick={() => pick('')} />}
            {shown.map(e => (
              <Option key={e.id} name={e.name} address={addressOf(e)} isOn={e.id === value} pick={() => pick(e.id)} />
            ))}
            {q.trim() && !shown.length && (
              <span class="sub" style={{ padding: 8, fontSize: 12 }}>
                No environment has that name
              </span>
            )}
          </div>
          <span class="rule" />
          <button type="button" class="menu-opt" style={{ color: 'var(--patina)' }} onClick={editEnvironments}>
            {list.length ? 'Edit environments' : 'Add an environment'}
          </button>
        </div>
      )}
    </>
  )
}

function Option({ name, address, isOn, pick }: { name: string; address: string; isOn: boolean; pick: () => void }) {
  return (
    <button type="button" class="menu-opt" aria-pressed={isOn} title={address ? `${name} · ${address}` : name} onClick={pick}>
      <span class="ellipsis" style={{ width: 88, flexShrink: 0 }}>
        {name}
      </span>
      <span class="mono sub ellipsis">{address}</span>
    </button>
  )
}
