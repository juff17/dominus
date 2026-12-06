// New agent: a task, a folder, and what it runs with. It starts in the
// background, and opens in Session once dominusd sees it.

import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, act, asking, call, currentNav, home, openAgent, openDialog, useApi, useIdempotencyKey, useLive, useNav } from '../api.ts'
import { pastedImages, autoFocus, ICON, Icon, Scrim, Seg, Switch } from '../ui.tsx'
import { sandboxMode, sandboxed } from '../../../../ghostty/agents/sandbox-policy.ts'

type Choice = { value: string; label: string }
type Row = { key: string; value: unknown; choices?: Choice[] }
type SettingsView = { sections: { id: string; rows: Row[] }[] }
// What each field offers is what its Settings row offers (settings/
// catalog.ts, models.ts): a model added there shows here, as in the TUI's
// New agent. These stand in only until the settings are read.
const FALLBACK = { model: ['default'], mode: ['default', 'auto', 'acceptEdits', 'plan'], effort: ['default', 'low', 'medium', 'high'] }
const choicesOf = (view: SettingsView | null, key: string, fallback: string[]): Choice[] =>
  view?.sections.flatMap(s => s.rows).find(r => r.key === key)?.choices ?? fallback.map(value => ({ value, label: value }))

export function NewAgent() {
  const { newAgent } = useNav()
  const { snapshot } = useLive()
  const settings = useApi<SettingsView>('/v1/settings')
  const folders = useApi<{ folders: { path: string; isGitRepo: boolean; branch: string | null }[] }>('/v1/folders?limit=8')
  const [prompt, setPrompt] = useState(newAgent?.prompt ?? '')
  // Each pasted image keeps the number its [Image #n] in the task says, as
  // the TUI's New agent keeps it: one removed leaves a gap, never renumbers
  // the rest under their placeholders.
  const [images, setImages] = useState<{ n: number; path: string }[]>([])
  const lastImage = useRef(0)
  const [runsIn, setRunsIn] = useState<'select' | 'default'>('select')
  // As it shows in the field, ~ for home: what you type is kept as typed
  // (dominusd expands the ~), never rewritten under the caret.
  const [folder, setFolder] = useState(home(newAgent?.folder ?? ''))
  // A branch for each Runs in, as New agent in the hub keeps them
  // (newagent.ts otherBranch): Default starts on Current branch, as the
  // default folder may not be a repo (home, when none is set).
  type Branch = 'worktree' | 'current'
  const [branches, setBranches] = useState<Record<'select' | 'default', Branch>>({ select: 'worktree', default: 'current' })
  const branch = branches[runsIn]
  const setBranch = (b: Branch) => setBranches(x => ({ ...x, [runsIn]: b }))
  const [model, setModel] = useState('default')
  const [mode, setMode] = useState('auto')
  const [effort, setEffort] = useState('medium')
  const models = choicesOf(settings.data, 'newAgent.task.model', FALLBACK.model)
  const modes = choicesOf(settings.data, 'newAgent.task.mode', FALLBACK.mode)
  const efforts = choicesOf(settings.data, 'newAgent.task.effort', FALLBACK.effort)
  const [chrome, setChrome] = useState(false)
  const [sandbox, setSandbox] = useState(false)
  // Settings › General › Sandbox: all or none decides for every agent, and
  // this switch only shows it.
  const [sandboxSetBy, setSandboxSetBy] = useState<'each' | 'all' | 'none'>('each')
  const [busy, setBusy] = useState(false)
  const keyOf = useIdempotencyKey()
  const [defaultFolder, setDefaultFolder] = useState('')

  // The form starts from the New agent settings, as the TUI's does: once.
  // Settings are read again after any action anywhere, and the choices made
  // in the form since must stand.
  const started = useRef(false)
  const sending = useRef(false)
  useEffect(() => {
    const rows = new Map(settings.data?.sections.flatMap(s => s.rows).filter(r => r.key).map(r => [r.key, r.value]) ?? [])
    if (!rows.size || started.current) return
    started.current = true
    const v = <T,>(k: string, d: T) => (rows.has(k) ? (rows.get(k) as T) : d)
    setModel(v('newAgent.task.model', 'default'))
    setMode(v('newAgent.task.mode', 'auto'))
    setEffort(v('newAgent.task.effort', 'medium'))
    setChrome(v<string>('newAgent.task.chrome', 'off') === 'on')
    const values = Object.fromEntries(rows)
    setSandbox(sandboxed('task', values))
    setSandboxSetBy(sandboxMode(values))
    setBranches(x => ({ ...x, select: v('newAgent.task.branch', 'worktree') }))
    setDefaultFolder(v('general.folder', '') || '~')
  }, [settings.data])
  useEffect(() => {
    if (!folder && folders.data?.folders[0]) setFolder(home(folders.data.folders[0].path))
  }, [folders.data])

  const close = () => openDialog(null)
  const where = runsIn === 'default' ? defaultFolder : folder
  const start = async () => {
    // A ref, not busy: Ctrl+Enter twice in a frame sees the same render.
    if (!prompt.trim() || !where || !settings.data || sending.current) return
    sending.current = true
    setBusy(true)
    const body = {
      folder: where,
      prompt,
      model,
      permissionMode: mode,
      effort,
      hasChrome: chrome,
      isSandboxed: sandbox,
      inWorktree: branch === 'worktree',
      // Only those whose placeholder is still in the task.
      images: images.filter(im => prompt.includes(`[Image #${im.n}]`)),
    }
    const before = new Set(snapshot?.agents.map(a => a.id))
    const mine = currentNav().opened
    const res = await act('POST', '/v1/agents', body, keyOf(body))
    sending.current = false
    setBusy(false)
    if (!res.isOk) return
    // Only this dialog: closed meanwhile and another opened (a second
    // prompt being typed), that one stays.
    if (currentNav().dialog === 'newAgent' && currentNav().opened === mine) close()
    // Opens it once dominusd lists it, by the job the start printed; until
    // then the board shows it arriving. Not once you've gone elsewhere. Its
    // title is Claude Code's own, so the name only finds one from a dominusd
    // that predates jobId.
    const { name, jobId } = (res.body as { name?: string; jobId?: string } | null) ?? {}
    if (!name && !jobId) return
    const isIt = (a: Agent) => (jobId ? a.jobId === jobId : a.title === name)
    const from = currentNav().route
    const t0 = Date.now()
    const look = setInterval(async () => {
      const r = await call<{ agents: Agent[] }>('GET', '/v1/agents')
      const found = r.status === 200 ? r.body.agents.find(a => !before.has(a.id) && isIt(a)) : undefined
      // Not over a question: this comes by itself, up to 20 s later.
      if (found && currentNav().route === from && !asking()) openAgent(found)
      if (found || currentNav().route !== from || Date.now() - t0 > 20_000) clearInterval(look)
    }, 700)
  }
  const onPaste = async (e: ClipboardEvent) => {
    const paths = await pastedImages(e, 'agent')
    if (!paths.length) return
    // Numbered from a ref, not this render's images: a second paste whose
    // upload ends meanwhile would take the same number.
    const n0 = Math.max(lastImage.current, images.reduce((n, im) => Math.max(n, im.n), 0))
    lastImage.current = n0 + paths.length
    setImages(i => [...i, ...paths.map((path, k) => ({ n: n0 + k + 1, path }))])
    setPrompt(p => `${p}${p && !p.endsWith(' ') ? ' ' : ''}${paths.map((_, k) => `[Image #${n0 + k + 1}]`).join(' ')}`)
  }
  return (
    <>
      <Scrim close={close} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="na-title"
        class="dialog"
        style={{ top: '50%', transform: 'translate(-50%, -50%)', width: 'min(720px, 92vw)', maxHeight: '92vh' }}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void start()
        }}
      >
        <header>
          <h2 id="na-title" style={{ fontSize: 16, flex: 1 }}>
            New agent
          </h2>
          <span class="sub" style={{ fontSize: 12 }}>
            Runs in the background and opens beside the list
          </span>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div class="stack" style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '18px 20px', overflow: 'auto' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span class="lbl">Task</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', borderRadius: 10, background: 'var(--crust)', border: '1px solid var(--patina)' }}>
              <textarea aria-label="Task" rows={4} ref={autoFocus} value={prompt} onInput={e => setPrompt((e.target as HTMLTextAreaElement).value)} onPaste={e => void onPaste(e)} style={{ border: 0, background: 'transparent', font: '13px/20px var(--font-ui)', resize: 'none', outline: 'none' }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {images.map(({ n, path: p }) => (
                  <span key={p} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px 4px 4px', borderRadius: 8, background: 'var(--base)', border: '1px solid var(--surface0)' }}>
                    <span style={{ width: 36, height: 26, borderRadius: 5, background: 'var(--surface0)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Icon d={ICON.image} size={16} color="var(--overlay2)" />
                    </span>
                    <span class="mono" style={{ fontSize: 11.5 }}>
                      Image #{n} · {p.split('/').pop()}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove Image #${n}`}
                      class="sub"
                      style={{ border: 0, background: 'transparent' }}
                      onClick={() => {
                        setImages(x => x.filter(y => y.path !== p))
                        // Its placeholder and the one space before it, and nothing else of the task.
                        setPrompt(t => t.replace(` [Image #${n}]`, '').replace(`[Image #${n}]`, ''))
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <span class="grow" />
                <span class="sub" style={{ fontSize: 11.5 }}>
                  Paste images
                </span>
              </div>
            </div>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '110px minmax(0, 1fr)', gap: '14px 16px', alignItems: 'center' }}>
            <span class="lbl">Runs in</span>
            <div>
              <Seg label="Runs in" value={runsIn} options={['select', 'default'] as const} names={{ select: 'Select folder', default: 'Default folder' }} onChange={setRunsIn} />
            </div>
            <span class="lbl" style={{ alignSelf: 'start', paddingTop: 8 }}>
              Folder
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div class="field" style={{ height: 34, borderColor: 'var(--surface1)', opacity: runsIn === 'default' ? 0.6 : 1 }}>
                <Icon d={ICON.folder} size={15} color="var(--overlay2)" />
                <input aria-label="Folder" class="mono" disabled={runsIn === 'default'} value={runsIn === 'default' ? defaultFolder : folder} onInput={e => setFolder((e.target as HTMLInputElement).value)} style={{ fontSize: 12.5 }} />
              </div>
              {runsIn === 'select' && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <span class="sub" style={{ fontSize: 11.5, alignSelf: 'center' }}>
                    Recent
                  </span>
                  {folders.data?.folders.map(f => {
                    const on = home(f.path) === folder
                    return (
                      <button type="button" key={f.path} aria-pressed={on} title={f.path} onClick={() => setFolder(home(f.path))} class="mono" style={{ height: 26, padding: '0 9px', borderRadius: 999, border: `1px solid ${on ? 'var(--patina)' : 'var(--surface1)'}`, background: on ? 'rgba(95, 204, 169, 0.14)' : 'transparent', color: on ? 'var(--patina)' : 'var(--text)', fontSize: 11.5 }}>
                        {f.path.split('/').pop()}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <span class="lbl">Branch</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Seg label="Branch" value={branch} options={['worktree', 'current'] as const} names={{ worktree: 'Own worktree', current: 'Current branch' }} onChange={setBranch} />
            </div>
            <span class="lbl">Model</span>
            <div>
              <Seg label="Model" value={model} options={models.map(c => c.value)} names={Object.fromEntries(models.map(c => [c.value, c.label]))} onChange={setModel} />
            </div>
            <span class="lbl">Mode</span>
            <div>
              <Seg label="Permission mode" value={mode} options={modes.map(c => c.value)} onChange={setMode} />
            </div>
            <span class="lbl">Effort</span>
            <div>
              <Seg label="Effort" value={effort} options={efforts.map(c => c.value)} onChange={setEffort} />
            </div>
            <span class="lbl">Options</span>
            <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap' }}>
              <Switch label="Chrome" on={chrome} onChange={setChrome}>
                Chrome
              </Switch>
              <Switch
                label="Run in the sandbox"
                on={sandbox}
                onChange={setSandbox}
                disabled={sandboxSetBy !== 'each'}
                title={sandboxSetBy === 'each' ? undefined : `Settings › General › Sandbox runs ${sandboxSetBy === 'all' ? 'every agent in the sandbox' : 'no agent in the sandbox'}`}
              >
                Run in the sandbox
              </Switch>
            </div>
          </div>
        </div>
        <footer>
          <span class="grow" />
          <button type="button" class="b b-line b-big" onClick={close}>
            Cancel
          </button>
          {/* Held until Settings are read: what the form sends is then what
              they say, not its own starting values (sandbox off among them). */}
          <button type="button" class="b b-fill b-big" disabled={busy || !prompt.trim() || !where || !settings.data} onClick={() => void start()}>
            {busy ? 'Starting…' : 'Start agent'}
          </button>
        </footer>
      </div>
    </>
  )
}
