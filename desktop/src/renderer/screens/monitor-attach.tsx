import { useRef, useState } from 'preact/hooks'
import { prRef } from '../../../../backend/core/pr-label.ts'
import { MODEL_IDS, fitEffort, modelEfforts } from '../../../../backend/settings/models.ts'
import { Until, useIdempotencyKey, useOnce } from '../api.ts'
import { useOnlyOne } from '../onlyone.ts'
import { actOnce } from '../endpoints.ts'
import { PromptBox } from '../dictation/promptbox.tsx'
import { useFill } from '../effects.ts'
import { type KeptForm, keptForms } from '../keptform.ts'
import { Check, CloseButton, Tag } from '../parts.tsx'
import { counted } from '../states.ts'
import { ImageFor, Pick, forget, numbered, useKeptForm } from '../ui.tsx'
import { forgeName } from './logins.tsx'
import type { Pr, PrList } from '../../../../backend/services/monitors/api.ts'
import { among } from './choices.ts'
import { useChoiceNames } from './settingchoices.ts'
import { Button } from '../button.tsx'

const WATCH = ['pipeline', 'comments', 'rebase', 'ping'] as const

type Attach = PrList['attach']
type PrsRead = { data: PrList | null; confirmed: () => Promise<PrList | null> }

type AttachPicks = Omit<Attach, 'watch'> & { watch: Partial<Attach['watch']>; marked: readonly string[] }
const forms = keptForms<AttachPicks>(forget, 'adding the monitor you described', ({ marked }) => Boolean(marked?.length))
export const attachFrom = (page: 'hub' | 'monitors'): KeptForm<AttachPicks> => forms.at(page)

export function AttachForm({ form, prs, read, close, onStarted }: { form: KeptForm<AttachPicks>; prs: readonly Pr[]; read: PrsRead; close: () => void; onStarted: (prUrls: readonly string[]) => void }) {
  const attach = read.data?.attach
  const [busy, once] = useOnlyOne(form.id)
  const keyOf = useIdempotencyKey()
  const [watch, setWatch] = useState({ pipeline: true, comments: true, rebase: true, ping: false })
  const [until, setUntil] = useState<Until>('merged')
  const [model, setModel] = useState('sonnet')
  const [effort, setEffort] = useState('medium')
  const { text: brief, pictures } = useKeptForm(form, ImageFor.Agent)
  const watchNames = useChoiceNames('monitors.watch')
  const untilNames = useChoiceNames('monitors.until')
  useFill(read, ({ attach: saved }) => {
    const mine = form.picks()
    const startModel = mine.model ?? saved.model
    setWatch({ ...saved.watch, ...mine.watch })
    setUntil(mine.until ?? saved.until)
    setModel(startModel)
    setEffort(fitEffort(startModel, mine.effort ?? saved.effort))
  })
  const start = async () => {
    const { images } = pictures
    const start = { prUrls: prs.map(p => p.url), watch, until, model: among(MODEL_IDS, model), effort, brief, images: numbered(images) }
    const res = await once(() => actOnce(keyOf(start), 'POST /v1/monitors', {}, start))
    if (res?.isOk) {
      form.sent(brief, images)
      onStarted(start.prUrls)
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
            <Check key={k} on={watch[k]} onChange={on => (form.pick({ watch: { ...form.picks().watch, [k]: on } }), setWatch(w => ({ ...w, [k]: on })))}>
              {watchNames[k] ?? k}
            </Check>
          ))}
        </fieldset>
        <div class="attach-fields">
          <span class="lbl">Until</span>
          <Pick label="Until" value={until} options={[Until.Merged, Until.Pipeline, Until.Hours8, Until.Hours24] as const} names={untilNames} onChange={u => (form.pick({ until: u }), setUntil(u))} />
          <span class="lbl">Model</span>
          <Pick menu label="Model" value={model} options={attach?.models ?? [model]} onChange={m => (form.pick({ model: m }), setModel(m), setEffort(e => fitEffort(m, e)))} />
          <span class="lbl">Effort</span>
          <Pick menu label="Effort" value={effort} options={modelEfforts(attach?.efforts ?? [effort], model)} onChange={e => (form.pick({ effort: e }), setEffort(e))} />
        </div>
        <div class="attach-brief">
          <label class="lbl" for="babysit-brief">Brief (optional)</label>
          <PromptBox id="babysit-brief" label="Brief" rows={3} placeholder="Anything the monitor should know." value={brief} onChange={form.type} pictures={pictures} />
        </div>
      </div>
      <footer>
        <span class="sub grow">
          Starts {counted(prs.length, 'monitor')} in the background
        </span>
        <Button kind="main" disabled={busy || pictures.isAdding} onClick={() => void start()}>
          {busy ? 'Adding…' : 'Add monitor'}
        </Button>
      </footer>
    </aside>
  )
}

export function PipeWatch({ onStarted }: { onStarted?: () => void }) {
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [link, setLink] = useState('')
  const latest = useRef(link)
  latest.current = link
  const watchStart = async () => {
    const start = { target: link.trim() }
    const res = await once(() => actOnce(keyOf(start), 'POST /v1/monitors', {}, start))
    if (!res?.isOk || latest.current !== link) return
    setLink('')
    onStarted?.()
  }
  return (
    <footer class="pipe-watch">
      <span class="lbl">Watch a pipeline</span>
      <input aria-label="Pipeline to watch" class="grow field" placeholder="A pipeline link, a run link, or project@ref" value={link} onInput={e => setLink((e.target as HTMLInputElement).value)} />
      <Button disabled={busy || !link.trim()} onClick={() => void watchStart()}>
        {busy ? 'Adding…' : 'Add monitor'}
      </Button>
    </footer>
  )
}
