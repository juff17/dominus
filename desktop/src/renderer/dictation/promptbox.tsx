import type { ComponentChildren, RefObject } from 'preact'
import { useRef, useState } from 'preact/hooks'
import { useDom, useSync } from '../effects.ts'
import { ICON } from '../icons.tsx'
import { type Dictation, Phase, useDictation } from './dictation.ts'
import { WAVE, useSound, wavePath } from './wave.ts'
import { IconButton } from '../button.tsx'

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
  onPaste?: (e: ClipboardEvent) => void
  onKey?: (e: KeyboardEvent) => boolean
  foot?: (mic: ComponentChildren, wave: ComponentChildren) => ComponentChildren
  children?: ComponentChildren
}

export function PromptBox({ label, value, onChange, rows = 1, id, placeholder, maxLength, isDisabled = false, isSending = false, isFocused = false, box, submitOn, onSubmit, onCancel, onPaste, onKey, foot, children }: Props) {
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
    onSubmit()
  }
  const mic = dictation.isOn && !isDisabled && !isSending && <MicButton d={dictation} />
  return (
    <div class="prompt" data-dictation={dictation.phase}>
      <div class="prompt-box">
        <textarea
          ref={el}
          id={id}
          aria-label={label}
          placeholder={foot && dictation.phase !== Phase.Off ? HEARS[dictation.phase] : placeholder}
          maxLength={maxLength}
          disabled={isDisabled}
          rows={rows}
          value={value}
          onInput={e => onChange((e.target as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          style={{ minHeight: rows * 20 }}
        />
        {children}
        {foot ? foot(mic, dictation.phase !== Phase.Off && <Wave />) : mic}
      </div>
      <Said d={dictation} isBrief={!!foot} />
    </div>
  )
}

const MIC_LABEL: Record<Phase, string> = { off: 'Dictate', starting: 'Stop dictating', listening: 'Stop dictating', finishing: 'Transcribing' }

function MicButton({ d }: { d: Dictation }) {
  const isFinishing = d.phase === Phase.Finishing
  return (
    <IconButton icon={d.phase === Phase.Off ? ICON.mic : isFinishing ? ICON.spinner : ICON.stop} isStop={d.phase === Phase.Starting || d.phase === Phase.Listening} class="prompt-mic" label={MIC_LABEL[d.phase]} aria-pressed={d.phase !== Phase.Off} aria-disabled={isFinishing} title={`${MIC_LABEL[d.phase]} (Ctrl+Shift+Space)`} onMouseDown={e => e.preventDefault()} onClick={d.toggle} />
  )
}

const SAYS: Record<Phase, string> = { off: '', starting: 'Starting the microphone…', listening: 'Recording', finishing: 'Transcribing…' }

const HEARS: Record<Phase, string> = { off: '', starting: 'Starting the microphone…', listening: 'Listening…', finishing: 'Transcribing…' }

const Wave = () => (
  <span class="prompt-wave" role="status" aria-label="Recording">
    <svg width={WAVE.width} height={WAVE.height} aria-hidden="true">
      <path d={wavePath(useSound())} />
    </svg>
  </span>
)

function Said({ d, isBrief }: { d: Dictation; isBrief: boolean }) {
  if (d.problem)
    return (
      <span class="prompt-said bad" role="alert">
        {d.problem}
      </span>
    )
  if (d.phase === Phase.Off || (isBrief && !d.isLoud)) return null
  return (
    <span class="prompt-said">
      <span role="status">{SAYS[d.phase]}</span>
      {d.phase === Phase.Listening && <Clock />}
      {d.phase === Phase.Listening && <span class="sub">{d.isLoud ? 'Your mic is too loud, which causes mistakes. Turn its input volume down.' : 'Press Esc or the mic to stop. Nothing is sent.'}</span>}
    </span>
  )
}

function Clock() {
  const [secs, setSecs] = useState(0)
  useSync(() => {
    const from = Date.now()
    const t = setInterval(() => setSecs(Math.floor((Date.now() - from) / 1000)), 250)
    return () => clearInterval(t)
  }, [])
  return (
    <span class="mono" aria-hidden="true">
      {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
    </span>
  )
}
