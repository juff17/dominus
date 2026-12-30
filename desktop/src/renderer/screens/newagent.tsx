import { useRef, useState } from 'preact/hooks'
import { type Brings, Dialog, act, currentNav, home, openDialog, openWhenListed, useApi, useIdempotencyKey, useLive, useNav } from '../api.ts'
import { FolderField } from './folderfield.tsx'
import { useAdjust, useSync } from '../effects.ts'
import { Check, Dialog as Frame } from '../parts.tsx'
import { ImageFor, Pick, Switch, Thumbs, usePasted } from '../ui.tsx'
import { PromptBox } from '../dictation/promptbox.tsx'
import { TrustNotice } from './trust.tsx'
import { SandboxMode, Starter, sandboxMode, sandboxed } from '../../../../backend/agents/sandbox-policy.ts'
import { CoderId } from '../../../../backend/agents/coders/coder.ts'
import { EFFORTS, fitEffort, modelEfforts } from '../../../../backend/settings/models.ts'
import { Button } from '../button.tsx'

type Choice = { value: string; label: string }
type Row = { key: string; value: unknown; choices?: Choice[] }
type SettingsView = { sections: { id: string; rows: Row[] }[] }
const FALLBACK = { model: ['default'], mode: ['default', 'auto', 'acceptEdits', 'plan'], effort: ['default', ...EFFORTS] }
const choicesOf = (view: SettingsView | null, key: string, fallback: string[]): Choice[] =>
  view?.sections.flatMap(s => s.rows).find(r => r.key === key)?.choices ?? fallback.map(value => ({ value, label: value }))

const NO_SKILL: Choice = { value: '', label: 'None' }
const savedValue = (view: SettingsView | null, key: string): unknown => view?.sections.flatMap(s => s.rows).find(r => r.key === key)?.value

const Branch = { Worktree: 'worktree', Current: 'current' } as const
type Branch = (typeof Branch)[keyof typeof Branch]

export function NewAgent() {
  const { newAgent } = useNav()
  const { snapshot } = useLive()
  const settings = useApi<SettingsView>('/v1/settings')
  const folders = useApi<{ folders: { path: string; isGitRepo: boolean; branch: string | null }[] }>('/v1/folders?limit=8')
  const [prompt, setPrompt] = useState(newAgent?.prompt ?? '')
  const { images, paste, remove } = usePasted(ImageFor.Agent)
  const [folder, setFolder] = useState(home(newAgent?.folder ?? ''))
  const [branch, setBranch] = useState<Branch>(Branch.Worktree)
  const picked = useRef<{ model?: string; mode?: string; effort?: string; sandbox?: boolean; branch?: Branch; skill?: string }>({})
  const [model, setModel] = useState('default')
  const [mode, setMode] = useState('auto')
  const [effort, setEffort] = useState('medium')
  const [skill, setSkill] = useState<string | null>(null)
  const models = choicesOf(settings.data, 'newAgent.task.model', FALLBACK.model)
  const modes = choicesOf(settings.data, 'newAgent.task.mode', FALLBACK.mode)
  const efforts = choicesOf(settings.data, 'newAgent.task.effort', FALLBACK.effort)
  const skills = [...choicesOf(settings.data, 'agents.skill', []), NO_SKILL]
  const isAgy = savedValue(settings.data, 'general.coder') === CoderId.Antigravity
  const hasSkills = !isAgy
  const [sandbox, setSandbox] = useState(false)
  const [sandboxSetBy, setSandboxSetBy] = useState<'each' | 'all' | 'none'>('each')
  const [busy, setBusy] = useState(false)
  const [jump, setJump] = useState(true)
  const keyOf = useIdempotencyKey()

  const started = useRef(false)
  const sending = useRef(false)
  useAdjust(() => {
    const rows = new Map(settings.data?.sections.flatMap(s => s.rows).filter(r => r.key).map(r => [r.key, r.value]) ?? [])
    if (!rows.size || started.current) return
    started.current = true
    const v = <T,>(k: string, d: T) => (rows.has(k) ? (rows.get(k) as T) : d)
    const mine = picked.current
    const startModel = mine.model ?? v('newAgent.task.model', 'default')
    setModel(startModel)
    setMode(mine.mode ?? v('newAgent.task.mode', 'auto'))
    setEffort(fitEffort(startModel, mine.effort ?? v('newAgent.task.effort', 'medium')))
    setSkill(mine.skill ?? v<string | null>('agents.skill', null))
    const values = Object.fromEntries(rows)
    setSandbox(sandboxed(Starter.Task, values, mine.sandbox))
    setSandboxSetBy(sandboxMode(values))
    setBranch(mine.branch ?? v('newAgent.task.branch', Branch.Worktree))
  }, [settings.data])
  useAdjust(() => {
    if (!folder && folders.data?.folders[0]) setFolder(home(folders.data.folders[0].path))
  }, [folders.data])

  const close = () => openDialog(null)
  const [checked, setChecked] = useState('')
  useSync(() => {
    const t = setTimeout(() => setChecked(folder.trim()), 250)
    return () => clearTimeout(t)
  }, [folder])
  const check = useApi<{ path: string; exists: boolean; isGitRepo: boolean; untrusted?: { folder: string; brings: Brings[] } | null }>(checked ? `/v1/folders/check?path=${encodeURIComponent(checked)}` : null)
  const isMissing = check.data?.path === folder.trim() && !check.data.exists
  const notRepo = sandboxSetBy === SandboxMode.Each && check.data?.path === folder.trim() && check.data.exists && !check.data.isGitRepo
  const cannotSandbox = isAgy && sandboxSetBy === SandboxMode.Each
  const inSandbox = sandbox && !notRepo && !cannotSandbox
  const sandboxNote =
    isAgy && sandboxSetBy === SandboxMode.All
      ? 'Settings › General › Sandbox runs every agent in the sandbox, which AGY can’t run in yet'
      : sandboxSetBy !== SandboxMode.Each
        ? `Settings › General › Sandbox runs ${sandboxSetBy === SandboxMode.All ? 'every agent in the sandbox' : 'no agent in the sandbox'}`
        : cannotSandbox
          ? 'AGY can’t run in the sandbox yet, so the agent runs outside it'
          : notRepo
            ? 'The folder isn’t a git repo, so the agent runs outside the sandbox'
            : undefined
  const untrusted = check.data?.path === folder.trim() ? check.data.untrusted : null
  const start = async () => {
    if (!prompt.trim() || !folder || !settings.data || sending.current) return
    sending.current = true
    setBusy(true)
    const body = {
      folder,
      prompt,
      model,
      permissionMode: mode,
      effort,
      ...(hasSkills && skill !== null ? { skill } : {}),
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
    <Frame
      label="New agent"
      close={close}
      width="large"
      onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void start()
      }}
      aside={<span class="said">{jump ? 'Runs in the background and opens beside the list' : 'Runs in the background'}</span>}
      footer={
        <>
          <Check on={jump} onChange={setJump}>
            Jump to session
          </Check>
          <span class="grow" />
          <Button size="big" onClick={close}>
            Cancel
          </Button>
          <Button kind="main" size="big" disabled={busy || !prompt.trim() || !folder || !settings.data} onClick={() => void start()}>
            {busy ? 'Starting…' : untrusted ? 'Trust and start' : 'Start agent'}
          </Button>
        </>
      }
    >
      <div class="stack agent-form">
        <div class="col near">
          <label class="lbl" for="na-task">
            Task
          </label>
          <PromptBox id="na-task" label="Task" rows={4} isFocused isSending={busy} value={prompt} onChange={setPrompt} onPaste={e => void paste(e)}>
            <div class="prompt-foot">
              <Thumbs images={images} remove={remove} />
              <span class="grow" />
              <span class="said">
                Paste images to attach them
              </span>
            </div>
          </PromptBox>
        </div>
        <div class="agent-fields">
          <span class="lbl agent-top-lbl">
            Folder
          </span>
          <div class="agent-folder">
            <FolderField label="Folder" value={folder} onChange={setFolder} />
            {isMissing && (
              <span role="alert" class="field-err">
                This folder doesn’t exist.
              </span>
            )}
            <div class="agent-recent">
              <span class="said">
                Recent
              </span>
              {folders.data?.folders.map(f => {
                const on = home(f.path) === folder
                return (
                  <button type="button" key={f.path} class="toggle-pill" aria-pressed={on} title={f.path} onClick={() => setFolder(home(f.path))}>
                    {f.path.split('/').pop()}
                  </button>
                )
              })}
            </div>
            {untrusted && <TrustNotice folder={home(untrusted.folder)} brings={untrusted.brings} />}
          </div>
          <span class="lbl">Branch</span>
          <div class="agent-line">
            <Pick label="Branch" value={branch} options={[Branch.Worktree, Branch.Current] as const} names={{ worktree: 'Own worktree', current: 'Current branch' }} onChange={b => ((picked.current.branch = b), setBranch(b))} />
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
          {hasSkills && skill !== null && (
            <>
              <span class="lbl">Skill</span>
              <div>
                <Pick menu label="Skill" value={skill} options={skills.map(c => c.value)} names={Object.fromEntries(skills.map(c => [c.value, c.label]))} onChange={s => ((picked.current.skill = s), setSkill(s))} />
              </div>
            </>
          )}
          <span class="lbl">Options</span>
          <div class="agent-switches">
            <Switch
              label="Run in the sandbox"
              on={inSandbox}
              onChange={on => ((picked.current.sandbox = on), setSandbox(on))}
              disabled={sandboxSetBy !== SandboxMode.Each || notRepo || cannotSandbox}
              title={sandboxNote}
            >
              Run in the sandbox
            </Switch>
          </div>
        </div>
      </div>
    </Frame>
  )
}
