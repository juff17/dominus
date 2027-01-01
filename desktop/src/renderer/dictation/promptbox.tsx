import type { ComponentChildren, RefObject } from 'preact'
import { useRef } from 'preact/hooks'
import { useDom } from '../effects.ts'
import { ICON, Icon } from '../icons.tsx'
import { type Dictation, Phase, useDictation } from './dictation.ts'
import { WAVE, useWave } from './wave.ts'
import { Button, IconButton } from '../button.tsx'
import { type Pictures, Thumbs } from '../ui.tsx'

export const SubmitOn = { Enter: 'enter', ModEnter: 'modEnter' } as const
export type SubmitOn = (typeof SubmitOn)[keyof typeof SubmitOn]

type Props = {
  label: string
  value: string
  onChange: (text: string) => void
  rows?: number
  id?: string
  placeholder?: string
  maxLength?: number
  isDisabled?: boolean
  isSending?: boolean
  isFocused?: boolean
  box?: RefObject<HTMLTextAreaElement | null>
  submitOn?: SubmitOn
  onSubmit?: () => void
  onCancel?: () => void
  onKey?: (e: KeyboardEvent) => boolean
  pictures?: Pictures
  note?: ComponentChildren
  acts?: ComponentChildren
  send?: { label: string; isBlocked?: boolean; idle?: ComponentChildren }
  children?: ComponentChildren
}

export function PromptBox({ label, value, onChange, rows = 1, id, placeholder, maxLength, isDisabled = false, isSending = false, isFocused = false, box, submitOn, onSubmit, onCancel, onKey, pictures, note, acts, send, children }: Props) {
  const own = useRef<HTMLTextAreaElement>(null)
  const el = box ?? own
  const dictation = useDictation(el, onChange, isDisabled || isSending)
  useDom(el, box => (isFocused ? box.focus() : undefined), [])
  const onKeyDown = (e: KeyboardEvent) => {
    if (onKey?.(e)) {
      e.preventDefault()
      return
    }
    if (e.key === 'Escape' && onCancel) {
      e.stopPropagation()
      onCancel()
    }
    if (e.key !== 'Enter' || e.isComposing || !onSubmit || !submitOn) return
    if (submitOn === SubmitOn.Enter ? e.shiftKey : !(e.ctrlKey || e.metaKey)) return
    e.preventDefault()
    if (hasText || !isHearing) onSubmit()
  }
  const hasMic = dictation.isOn && !isDisabled && !isSending
  const isHearing = dictation.phase !== Phase.Off
  const hasText = value.trim() !== ''
  const canSend = hasText || (!isHearing && (pictures?.images.length ?? 0) > 0)
  return (
    <div class="prompt" data-dictation={dictation.phase}>
      {pictures && <Thumbs images={pictures.images} remove={pictures.remove} />}
      <div class="prompt-box">
        <textarea
          ref={el}
          id={id}
          aria-label={label}
          placeholder={dictation.phase === Phase.Listening ? 'Listening…' : placeholder}
          maxLength={maxLength}
          disabled={isDisabled}
          rows={rows}
          value={value}
          onInput={e => onChange((e.target as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
          onPaste={pictures && (e => void pictures.paste(e))}
          style={{ minHeight: `${rows}lh` }}
        />
        {children}
        {(hasMic || pictures || note || acts || send) && (
          <div class="prompt-acts">
            {pictures && <AttachButton add={pictures.add} isDisabled={isDisabled || isSending} />}
            {dictation.phase === Phase.Listening ? <Wave /> : isHearing ? <span class="sub small grow" role="status">{WAITS[dictation.phase]}</span> : <span class="sub small grow">{note}</span>}
            {hasMic && <MicButton d={dictation} />}
            {acts}
            {send && !isHearing && !canSend && send.idle}
            {send && (isHearing || canSend) && (
              <Button kind="main" class="prompt-send" aria-label={send.label} title={submitOn === SubmitOn.Enter ? `${send.label} (Enter)` : send.label} disabled={!canSend || send.isBlocked} onClick={onSubmit}>
                <Icon d={ICON.stepUp} size={15} width={2} />
              </Button>
            )}
          </div>
        )}
      </div>
      <Said d={dictation} />
    </div>
  )
}

function AttachButton({ add, isDisabled }: { add: Pictures['add']; isDisabled: boolean }) {
  const files = useRef<HTMLInputElement>(null)
  const onPick = (e: Event) => {
    const input = e.target as HTMLInputElement
    void add([...(input.files ?? [])])
    input.value = ''
  }
  return (
    <>
      <input ref={files} type="file" accept="image/*" multiple hidden aria-label="Images to attach" onChange={onPick} />
      <IconButton icon={ICON.clip} label="Attach an image" title="Attach an image, or paste one" disabled={isDisabled} onClick={() => files.current?.click()} />
    </>
  )
}

const MIC_LABEL: Record<Phase, string> = { off: 'Dictate', starting: 'Stop dictating', listening: 'Stop dictating', finishing: 'Transcribing' }

function MicButton({ d }: { d: Dictation }) {
  const isFinishing = d.phase === Phase.Finishing
  return (
    <IconButton icon={d.phase === Phase.Off ? ICON.mic : isFinishing ? ICON.spinner : ICON.stop} isStop={d.phase === Phase.Starting || d.phase === Phase.Listening} class="prompt-mic" label={MIC_LABEL[d.phase]} aria-pressed={d.phase !== Phase.Off} aria-disabled={isFinishing} title={`${MIC_LABEL[d.phase]} (Ctrl+Shift+Space)`} onMouseDown={e => e.preventDefault()} onClick={d.toggle} />
  )
}

const WAITS: Partial<Record<Phase, string>> = { starting: 'Starting the microphone…', finishing: 'Transcribing…' }

function Wave() {
  const { path, ref } = useWave()
  return (
    <span class="prompt-wave" role="status" aria-label="Recording">
      <svg ref={ref} width={WAVE.width} height={WAVE.height} aria-hidden="true">
        <path d={path} />
      </svg>
    </span>
  )
}

function Said({ d }: { d: Dictation }) {
  if (d.problem)
    return (
      <span class="prompt-said bad" role="alert">
        {d.problem}
      </span>
    )
  if (!d.isLoud) return null
  return (
    <span class="prompt-said" role="status">
      Your mic is too loud, which causes mistakes. Turn its input volume down.
    </span>
  )
}
