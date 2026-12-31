import type { RefObject } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Heard } from '../../../../backend/services/workspace/dictation/session.ts'
import { type Reply, messageOf } from '../api.ts'
import { type Got, send as sendTo, upload, useGotCurrent } from '../endpoints.ts'
import { type Mic, openMic } from './mic.ts'
import { clearSound, hearSound } from './wave.ts'
import { type Spot, caretAfter, movedSpot, revealed, writeAt } from './spot.ts'

export const Phase = { Off: 'off', Starting: 'starting', Listening: 'listening', Finishing: 'finishing' } as const
export type Phase = (typeof Phase)[keyof typeof Phase]
export type Dictation = { isOn: boolean; phase: Phase; problem: string; isLoud: boolean; toggle: () => void }
type Run = { phase: Phase; isGone: boolean; isFull: boolean; mic: Mic | null; id: string; queue: Int16Array[]; sent: Promise<void> | null; spot: Spot; seen: string; heard: string; shown: string; isRevealing: boolean; stop: () => Promise<void> }

const SEND_MS = 100
const REVEAL_MS = 50
const FULL = 'Dictation stopped at 15 minutes, the most it takes at once. Your words are kept. Start it again to go on.'
let active: Run | null = null

const prefersStill = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

const why = (err: unknown): string => {
  const name = err instanceof Error ? err.name : ''
  if (name === 'NotAllowedError') return 'Microphone access is blocked.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone found.'
  if (name === 'NotReadableError' || name === 'AbortError') return 'Couldn’t open the microphone. Another app may be using it.'
  return `Dictation stopped: ${err instanceof Error ? err.message : String(err)}`
}

const bytesOf = (parts: readonly Int16Array[]): Uint8Array => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return new Uint8Array(out.buffer)
}

const heardFrom = (r: Reply<Got<'POST /v1/dictation/sessions/{dictationId}/finish'>>): Heard => {
  if (r.status !== 200) throw new Error(messageOf(r).message)
  return r.body
}

export function useDictation(box: RefObject<HTMLTextAreaElement | null>, onChange: (text: string) => void, isDisabled: boolean): Dictation {
  const { data } = useGotCurrent('GET /v1/dictation')
  const isOn = data?.isOn === true && data.model.state === 'ready'
  const [shown, setShown] = useState({ phase: Phase.Off as Phase, problem: '', isLoud: false })
  const mine = useRef<Run | null>(null)
  const change = useRef(onChange)
  change.current = onChange

  const end = (run: Run, problem = '') => {
    if (run.isGone) return
    run.isGone = true
    run.mic?.close()
    run.queue = []
    if (active === run) active = null
    if (mine.current === run) mine.current = null
    setShown({ phase: Phase.Off, problem, isLoud: false })
  }
  const drop = (run: Run, problem = '') => {
    if (run.isGone) return
    if (run.id) void sendTo('DELETE /v1/dictation/sessions/{dictationId}', { dictationId: run.id })
    end(run, problem)
  }
  const show = (run: Run, phase: Phase) => {
    run.phase = phase
    setShown(s => ({ ...s, phase, problem: '' }))
  }

  const write = (run: Run, text: string) => {
    const el = box.current
    if (run.isGone || !el) return
    const spot = movedSpot(run.spot, run.seen, el.value)
    if (!spot) return drop(run, el.value ? 'Dictation stopped because you changed its words.' : '')
    const next = writeAt(el.value, spot, text, el.maxLength > 0 ? el.maxLength : undefined)
    run.spot = next.spot
    run.seen = next.value
    run.shown = text
    if (next.value === el.value) return
    const [from, to] = [el.selectionStart, el.selectionEnd].map(c => caretAfter(c, spot, next.spot))
    el.value = next.value
    el.setSelectionRange(from, to)
    if (to === next.value.length) el.scrollTop = el.scrollHeight
    change.current(next.value)
  }
  const reveal = (run: Run) => {
    write(run, prefersStill() ? run.heard : revealed(run.shown, run.heard))
    run.isRevealing = !run.isGone && run.shown !== run.heard
    if (run.isRevealing) setTimeout(() => reveal(run), REVEAL_MS)
  }
  const land = (run: Run, heard: Heard) => {
    run.heard = heard.text
    setShown(s => (s.isLoud === heard.isLoud ? s : { ...s, isLoud: heard.isLoud }))
    if (!run.isRevealing) reveal(run)
  }
  const fail = (run: Run, err: unknown) => {
    write(run, run.heard)
    drop(run, why(err))
  }

  const send = async (run: Run) => {
    if (run.isGone || !run.queue.length) return
    const bytes = bytesOf(run.queue.splice(0))
    const heard = heardFrom(await upload('POST /v1/dictation/sessions/{dictationId}/audio', { dictationId: run.id }, bytes, 'audio/l16'))
    run.isFull ||= heard.isFull
    land(run, heard)
  }
  const pump = async (run: Run) => {
    while (!run.isGone && run.phase === Phase.Listening) {
      await send(run)
      if (run.isFull && !run.isGone) return void stop(run)
      await new Promise(resolve => setTimeout(resolve, SEND_MS))
    }
  }

  const stop = async (run: Run) => {
    if (run.phase === Phase.Starting) return drop(run)
    if (run.phase !== Phase.Listening) return
    show(run, Phase.Finishing)
    try {
      await run.mic?.finish()
      await run.sent
      await send(run)
      if (run.isGone) return
      run.heard = heardFrom(await sendTo('POST /v1/dictation/sessions/{dictationId}/finish', { dictationId: run.id })).text
      write(run, run.heard)
      end(run, run.isFull ? FULL : '')
    } catch (err) {
      fail(run, err)
    }
  }

  const start = async () => {
    if (active) await active.stop()
    const el = box.current
    if (!el || active || mine.current || el.disabled) return
    el.focus()
    const run: Run = { phase: Phase.Starting, isGone: false, isFull: false, mic: null, id: '', queue: [], sent: null, spot: { start: el.selectionEnd, text: '' }, seen: el.value, heard: '', shown: '', isRevealing: false, stop: () => stop(run) }
    active = run
    mine.current = run
    clearSound()
    setShown({ phase: Phase.Starting, problem: '', isLoud: false })
    try {
      const r = await sendTo('POST /v1/dictation/sessions')
      if (r.status !== 201) return end(run, messageOf(r).message)
      run.id = r.body.id
      if (run.isGone) return void sendTo('DELETE /v1/dictation/sessions/{dictationId}', { dictationId: run.id })
      const mic = await openMic({ audio: pcm => {
        run.queue.push(pcm)
        hearSound(pcm)
      }, ended: () => void stop(run).then(() => setShown(s => ({ ...s, problem: 'The microphone was disconnected.' }))) })
      if (run.isGone) return mic.close()
      run.mic = mic
      show(run, Phase.Listening)
      run.sent = pump(run).catch((err: unknown) => fail(run, err))
    } catch (err) {
      drop(run, why(err))
    }
  }

  const toggle = () => void (mine.current ? stop(mine.current) : start())

  useEffect(() => {
    if (!isOn || isDisabled) {
      if (mine.current) drop(mine.current)
      return
    }
    const onKey = (e: KeyboardEvent) => {
      const run = mine.current
      const isStop = run !== null && e.key === 'Escape' && (run.phase === Phase.Starting || run.phase === Phase.Listening)
      const isToggle = e.code === 'Space' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (run !== null || (active === null && document.activeElement === box.current))
      if (!isStop && !isToggle) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!e.repeat) toggle()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isOn, isDisabled])
  useEffect(
    () => () => {
      if (mine.current) drop(mine.current)
    },
    [],
  )
  return { isOn, ...shown, toggle }
}
