import { useRef, useState } from 'preact/hooks'
import { prRef } from '../../../../backend/core/pr-label.ts'
import { fitEffort, modelEfforts } from '../../../../backend/settings/models.ts'
import { Until, act, useIdempotencyKey, useOnce } from '../api.ts'
import { PromptBox } from '../dictation/promptbox.tsx'
import { useAdjust } from '../effects.ts'
import { Check, CloseButton, Tag } from '../parts.tsx'
import { counted } from '../states.ts'
import { Pick } from '../ui.tsx'
import { forgeName } from './logins.tsx'
import type { Attach, Pr } from './monitors.tsx'
import { useChoiceNames } from './settingchoices.ts'

const WATCH = ['pipeline', 'comments', 'rebase', 'ping'] as const

export function AttachForm({ prs, attach, close, onStarted }: { prs: readonly Pr[]; attach?: Attach; close: () => void; onStarted: () => void }) {
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [watch, setWatch] = useState({ pipeline: true, comments: true, rebase: true, ping: false })
  const [until, setUntil] = useState<Until>('merged')
  const [model, setModel] = useState('sonnet')
  const [effort, setEffort] = useState('medium')
  const [brief, setBrief] = useState('')
  const seeded = useRef(false)
  const watchNames = useChoiceNames('monitors.watch')
  const untilNames = useChoiceNames('monitors.until')
  useAdjust(() => {
    if (!attach || seeded.current) return
    seeded.current = true
    setWatch(attach.watch)
    setUntil(attach.until as typeof until)
    setModel(attach.model)
    setEffort(attach.effort)
  }, [attach], { isAtStart: true })
  const start = async () => {
    const start = { prUrls: prs.map(p => p.url), watch, until, model, effort, brief }
    const res = await once(() => act('POST', '/v1/monitors/pr', start, keyOf(start)))
    if (res?.isOk) {
      setBrief('')
      onStarted()
    }
  }
  if (!prs.length) return null
  return (
    <aside aria-label="Add a monitor" class="drawer attach">
      <header class="over-head">
        <h2 class="grow">
          Add a monitor{' '}
          <span class="sub">
            to {prs.length} PR{prs.length > 1 ? 's' : ''}
          </span>
        </h2>
        <CloseButton onClick={close} />
      </header>
      <div class="stack attach-body">
        <div class="attach-prs">
          {prs.map(p => (
            <div key={p.url} class="panel">
              <span>
                <Tag>{forgeName(p.forge)}</Tag>
                <span class="mono">
                  {p.repo} {prRef(p.forge, p.number)}
                </span>
              </span>
              <span class="sub ellipsis">{p.title}</span>
            </div>
          ))}
        </div>
        <fieldset>
          <legend class="lbl">Watch</legend>
          {WATCH.map(k => (
            <Check key={k} on={watch[k]} onChange={on => setWatch(w => ({ ...w, [k]: on }))}>
              {watchNames[k] ?? k}
            </Check>
          ))}
        </fieldset>
        <div class="attach-fields">
          <span class="lbl">Until</span>
          <Pick label="Until" value={until} options={[Until.Merged, Until.Pipeline, Until.Hours8, Until.Hours24] as const} names={untilNames} onChange={setUntil} />
          <span class="lbl">Model</span>
          <Pick menu label="Model" value={model} options={attach?.models ?? [model]} onChange={m => (setModel(m), setEffort(e => fitEffort(m, e)))} />
          <span class="lbl">Effort</span>
          <Pick menu label="Effort" value={effort} options={modelEfforts(attach?.efforts ?? [effort], model)} onChange={setEffort} />
        </div>
        <div class="attach-brief">
          <label class="lbl" for="babysit-brief">Brief (optional)</label>
          <PromptBox id="babysit-brief" label="Brief" rows={3} placeholder="Anything the monitor should know." value={brief} onChange={setBrief} />
        </div>
      </div>
      <footer>
        <span class="sub grow">
          Starts {counted(prs.length, 'monitor')} in the background
        </span>
        <button type="button" class="b b-fill" disabled={busy} onClick={() => void start()}>
          {busy ? 'Adding…' : 'Add monitor'}
        </button>
      </footer>
    </aside>
  )
}

export function PipeWatch({ onStarted }: { onStarted?: () => void }) {
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [link, setLink] = useState('')
  const watchStart = async () => {
    const start = { target: link.trim() }
    const res = await once(() => act('POST', '/v1/monitors/pipeline', start, keyOf(start)))
    if (res?.isOk) {
      setLink('')
      onStarted?.()
    }
  }
  return (
    <footer class="pipe-watch">
      <span class="lbl">Watch a pipeline</span>
      <input aria-label="Pipeline to watch" class="grow field" placeholder="A pipeline link, a run link, or project@ref" value={link} onInput={e => setLink((e.target as HTMLInputElement).value)} />
      <button type="button" class="b b-accent" disabled={busy || !link.trim()} onClick={() => void watchStart()}>
        {busy ? 'Adding…' : 'Add monitor'}
      </button>
    </footer>
  )
}
