import { useEffect, useRef, useState } from 'preact/hooks'
import { prRef } from '../../../../backend/core/pr-label.ts'
import { fitEffort, modelEfforts } from '../../../../backend/settings/models.ts'
import { Until, act, useIdempotencyKey, useOnce } from '../api.ts'
import { PromptBox } from '../dictation/promptbox.tsx'
import { Pick } from '../ui.tsx'
import type { Attach, Pr } from './monitors.tsx'

export function AttachForm({ prs, attach, close, onStarted }: { prs: readonly Pr[]; attach?: Attach; close: () => void; onStarted: () => void }) {
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [watch, setWatch] = useState({ pipeline: true, comments: true, rebase: true, ping: false })
  const [until, setUntil] = useState<Until>('merged')
  const [model, setModel] = useState('sonnet')
  const [effort, setEffort] = useState('medium')
  const [brief, setBrief] = useState('')
  const seeded = useRef(false)
  useEffect(() => {
    if (!attach || seeded.current) return
    seeded.current = true
    setWatch(attach.watch)
    setUntil(attach.until as typeof until)
    setModel(attach.model)
    setEffort(attach.effort)
  }, [attach])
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
    <aside aria-label="Attach a monitor" class="drawer" style={{ width: 340, borderRadius: 'var(--radius-lg)', border: '1px solid var(--raised)' }}>
      <header style={{ display: 'flex', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid var(--raised)' }}>
        <h2 class="grow" style={{ fontSize: 'var(--text-lg)' }}>
          Attach to {prs.length} PR{prs.length > 1 ? 's' : ''}
        </h2>
        <button type="button" class="icon-btn" aria-label="Close" onClick={close}>×</button>
      </header>
      <div class="stack" style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 16, overflow: 'auto' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {prs.map(p => (
            <div key={p.url} style={{ display: 'flex', flexDirection: 'column', padding: '6px 8px', borderRadius: 'var(--radius-md)', background: 'var(--bg)' }}>
              <span class="mono" style={{ fontSize: 'var(--text-sm)' }}>
                {p.forge} {p.repo} {prRef(p.forge, p.number)}
              </span>
              <span class="sub ellipsis" style={{ fontSize: 'var(--text-sm)' }}>
                {p.title}
              </span>
            </div>
          ))}
        </div>
        <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <legend class="lbl" style={{ marginBottom: 6 }}>
            Watch
          </legend>
          {(
            [
              ['pipeline', 'Pipeline'],
              ['comments', 'Comments'],
              ['rebase', 'Rebase when behind'],
              ['ping', 'Ping on every comment'],
            ] as const
          ).map(([k, label]) => (
            <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={watch[k]} onChange={e => setWatch(w => ({ ...w, [k]: (e.target as HTMLInputElement).checked }))} />
              {label}
            </label>
          ))}
        </fieldset>
        <div style={{ display: 'grid', gridTemplateColumns: '60px 1fr', gap: '10px 12px', alignItems: 'center' }}>
          <span class="lbl">Until</span>
          <Pick label="Until" value={until} options={[Until.Merged, Until.Pipeline, Until.Hours8, Until.Hours24] as const} names={{ pipeline: 'passes' }} onChange={setUntil} />
          <span class="lbl">Model</span>
          <Pick menu label="Model" value={model} options={attach?.models ?? [model]} onChange={m => (setModel(m), setEffort(e => fitEffort(m, e)))} />
          <span class="lbl">Effort</span>
          <Pick menu label="Effort" value={effort} options={modelEfforts(attach?.efforts ?? [effort], model)} onChange={setEffort} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label class="lbl" for="babysit-brief">Brief (optional)</label>
          <PromptBox id="babysit-brief" label="Brief" rows={3} placeholder="Anything the babysitter should know." value={brief} onChange={setBrief} />
        </div>
      </div>
      <footer style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderTop: '1px solid var(--raised)', marginTop: 'auto' }}>
        <span class="sub grow" style={{ fontSize: 'var(--text-sm)' }}>
          Starts {prs.length} background pr-babysit{prs.length > 1 ? 's' : ''}
        </span>
        <button type="button" class="b b-fill" disabled={busy} onClick={() => void start()}>
          Start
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
    <footer style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: 'var(--panel)' }}>
      <span style={{ color: 'var(--accent)', fontWeight: 600 }}>+ Watch</span>
      <input aria-label="Pipeline to watch" class="grow field" placeholder="A pipeline link, a run link, or project@ref" value={link} onInput={e => setLink((e.target as HTMLInputElement).value)} style={{ height: 30, border: '1px solid var(--raised)', outline: 'none' }} />
      <button type="button" class="b b-accent" disabled={busy || !link.trim()} onClick={() => void watchStart()}>
        Start watching
      </button>
    </footer>
  )
}
