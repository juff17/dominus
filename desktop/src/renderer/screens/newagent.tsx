import { useEffect, useRef, useState } from 'preact/hooks'
import { type Brings, Dialog, act, currentNav, home, openDialog, openWhenListed, useApi, useIdempotencyKey, useLive, useNav } from '../api.ts'
import { FolderField } from './folderfield.tsx'
import { ICON, Icon, ImageFor, Pick, Scrim, Switch, Thumbs, autoFocus, usePasted } from '../ui.tsx'
import { TrustNotice } from './trust.tsx'
import { SandboxMode, Starter, sandboxMode, sandboxed } from '../../../../backend/agents/sandbox-policy.ts'
import { EFFORTS, fitEffort, modelEfforts } from '../../../../backend/settings/models.ts'

type Choice = { value: string; label: string }
type Row = { key: string; value: unknown; choices?: Choice[] }
type SettingsView = { sections: { id: string; rows: Row[] }[] }
const FALLBACK = { model: ['default'], mode: ['default', 'auto', 'acceptEdits', 'plan'], effort: ['default', ...EFFORTS] }
const choicesOf = (view: SettingsView | null, key: string, fallback: string[]): Choice[] =>
  view?.sections.flatMap(s => s.rows).find(r => r.key === key)?.choices ?? fallback.map(value => ({ value, label: value }))

export const RunsIn = { Select: 'select', Default: 'default' } as const
export type RunsIn = (typeof RunsIn)[keyof typeof RunsIn]
export function NewAgent() {
  const { newAgent } = useNav()
  const { snapshot } = useLive()
  const settings = useApi<SettingsView>('/v1/settings')
  const folders = useApi<{ folders: { path: string; isGitRepo: boolean; branch: string | null }[] }>('/v1/folders?limit=8')
  const [prompt, setPrompt] = useState(newAgent?.prompt ?? '')
  const { images, paste, remove } = usePasted(ImageFor.Agent)
  const [runsIn, setRunsIn] = useState<RunsIn>('select')
  const [folder, setFolder] = useState(home(newAgent?.folder ?? ''))
  const Branch = { Worktree: 'worktree', Current: 'current' } as const
type Branch = (typeof Branch)[keyof typeof Branch]
  const [branches, setBranches] = useState<Record<RunsIn, Branch>>({ select: Branch.Worktree, default: Branch.Current })
  const branch = branches[runsIn]
  const picked = useRef<{ model?: string; mode?: string; effort?: string; sandbox?: boolean; branch?: Branch }>({})
  const setBranch = (b: Branch) => {
    if (runsIn === RunsIn.Select) picked.current.branch = b
    setBranches(x => ({ ...x, [runsIn]: b }))
  }
  const [model, setModel] = useState('default')
  const [mode, setMode] = useState('auto')
  const [effort, setEffort] = useState('medium')
  const models = choicesOf(settings.data, 'newAgent.task.model', FALLBACK.model)
  const modes = choicesOf(settings.data, 'newAgent.task.mode', FALLBACK.mode)
  const efforts = choicesOf(settings.data, 'newAgent.task.effort', FALLBACK.effort)
  const [sandbox, setSandbox] = useState(false)
  const [sandboxSetBy, setSandboxSetBy] = useState<'each' | 'all' | 'none'>('each')
  const [busy, setBusy] = useState(false)
  const [jump, setJump] = useState(true)
  const keyOf = useIdempotencyKey()
  const [defaultFolder, setDefaultFolder] = useState('')

  const started = useRef(false)
  const sending = useRef(false)
  useEffect(() => {
    const rows = new Map(settings.data?.sections.flatMap(s => s.rows).filter(r => r.key).map(r => [r.key, r.value]) ?? [])
    if (!rows.size || started.current) return
    started.current = true
    const v = <T,>(k: string, d: T) => (rows.has(k) ? (rows.get(k) as T) : d)
    const mine = picked.current
    const startModel = mine.model ?? v('newAgent.task.model', 'default')
    setModel(startModel)
    setMode(mine.mode ?? v('newAgent.task.mode', 'auto'))
    setEffort(fitEffort(startModel, mine.effort ?? v('newAgent.task.effort', 'medium')))
    const values = Object.fromEntries(rows)
    setSandbox(sandboxed(Starter.Task, values, mine.sandbox))
    setSandboxSetBy(sandboxMode(values))
    setBranches(x => ({ ...x, select: mine.branch ?? v('newAgent.task.branch', 'worktree') }))
    setDefaultFolder(v('general.folder', '') || '~')
  }, [settings.data])
  useEffect(() => {
    if (!folder && folders.data?.folders[0]) setFolder(home(folders.data.folders[0].path))
  }, [folders.data])

  const close = () => openDialog(null)
  const where = runsIn === RunsIn.Default ? defaultFolder : folder
  const [checked, setChecked] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setChecked(where.trim()), 250)
    return () => clearTimeout(t)
  }, [where])
  const check = useApi<{ path: string; exists: boolean; isGitRepo: boolean; untrusted?: { folder: string; brings: Brings[] } | null }>(checked ? `/v1/folders/check?path=${encodeURIComponent(checked)}` : null)
  const isMissing = runsIn === RunsIn.Select && check.data?.path === where.trim() && !check.data.exists
  const notRepo = sandboxSetBy === SandboxMode.Each && check.data?.path === where.trim() && check.data.exists && !check.data.isGitRepo
  const inSandbox = sandbox && !notRepo
  const untrusted = check.data?.path === where.trim() ? check.data.untrusted : null
  const start = async () => {
    if (!prompt.trim() || !where || !settings.data || sending.current) return
    sending.current = true
    setBusy(true)
    const body = {
      folder: where,
      prompt,
      model,
      permissionMode: mode,
      effort,
      isSandboxed: inSandbox,
      inWorktree: branch === Branch.Worktree,
      ...(untrusted ? { trustFolder: true } : {}),
      images: images.map(({ path }, i) => ({ n: i + 1, path })),
    }
    const before = new Set(snapshot?.agents.map(a => a.id))
    const mine = currentNav().opened
    const res = await act('POST', '/v1/agents', body, keyOf(body))
    sending.current = false
    setBusy(false)
    if (!res.isOk) return
    if (currentNav().dialog === Dialog.NewAgent && currentNav().opened === mine) close()
    if (jump) openWhenListed(before, res.body)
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
            {jump ? 'Runs in the background and opens beside the list' : 'Runs in the background'}
          </span>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div class="stack" style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '18px 20px', overflow: 'auto' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span class="lbl">Task</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', borderRadius: 10, background: 'var(--crust)', border: '1px solid var(--patina)' }}>
              <textarea aria-label="Task" rows={4} ref={autoFocus} value={prompt} onInput={e => setPrompt((e.target as HTMLTextAreaElement).value)} onPaste={e => void paste(e)} style={{ border: 0, background: 'transparent', font: '13px/20px var(--font-ui)', resize: 'none', outline: 'none' }} />
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
                <Thumbs images={images} remove={remove} />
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
              <Pick label="Runs in" value={runsIn} options={[RunsIn.Select, RunsIn.Default] as const} names={{ select: 'Select folder', default: 'Default folder' }} onChange={setRunsIn} />
            </div>
            <span class="lbl" style={{ alignSelf: 'start', paddingTop: 8 }}>
              Folder
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <FolderField label="Folder" disabled={runsIn === RunsIn.Default} value={where} onChange={setFolder} />
              {isMissing && (
                <span role="alert" style={{ color: 'var(--red)', fontSize: 12 }}>
                  This folder doesn’t exist.
                </span>
              )}
              {runsIn === RunsIn.Select && (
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
              {untrusted && <TrustNotice folder={home(untrusted.folder)} brings={untrusted.brings} />}
            </div>
            <span class="lbl">Branch</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Pick label="Branch" value={branch} options={[Branch.Worktree, Branch.Current] as const} names={{ worktree: 'Own worktree', current: 'Current branch' }} onChange={setBranch} />
            </div>
            <span class="lbl">Model</span>
            <div>
              <Pick menu label="Model" value={model} options={models.map(c => c.value)} names={Object.fromEntries(models.map(c => [c.value, c.label]))} onChange={m => ((picked.current.model = m), setModel(m), setEffort(e => fitEffort(m, e)))} />
            </div>
            <span class="lbl">Mode</span>
            <div>
              <Pick menu label="Permission mode" value={mode} options={modes.map(c => c.value)} onChange={m => ((picked.current.mode = m), setMode(m))} />
            </div>
            <span class="lbl">Effort</span>
            <div>
              <Pick menu label="Effort" value={effort} options={modelEfforts(efforts.map(c => c.value), model)} onChange={e => ((picked.current.effort = e), setEffort(e))} />
            </div>
            <span class="lbl">Options</span>
            <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap' }}>
              <Switch
                label="Run in the sandbox"
                on={inSandbox}
                onChange={on => ((picked.current.sandbox = on), setSandbox(on))}
                disabled={sandboxSetBy !== SandboxMode.Each || notRepo}
                title={sandboxSetBy !== SandboxMode.Each ? `Settings › General › Sandbox runs ${sandboxSetBy === SandboxMode.All ? 'every agent in the sandbox' : 'no agent in the sandbox'}` : notRepo ? 'The folder isn’t a git repo, so the agent runs outside the sandbox' : undefined}
              >
                Run in the sandbox
              </Switch>
            </div>
          </div>
        </div>
        <footer>
          <label class="sub" style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer' }}>
            <input type="checkbox" checked={jump} onChange={e => setJump((e.target as HTMLInputElement).checked)} style={{ margin: 0, accentColor: 'var(--patina)' }} />
            Jump to session
          </label>
          <span class="grow" />
          <button type="button" class="b b-line b-big" onClick={close}>
            Cancel
          </button>
          <button type="button" class="b b-fill b-big" disabled={busy || !prompt.trim() || !where || !settings.data} onClick={() => void start()}>
            {busy ? 'Starting…' : untrusted ? 'Trust and start' : 'Start agent'}
          </button>
        </footer>
      </div>
    </>
  )
}
