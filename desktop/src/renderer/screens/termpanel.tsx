import { useEffect, useRef, useState } from 'preact/hooks'
import { Term } from './terminal.tsx'

type Job = { id: number; argv: string[]; done: (code: number | null) => void; isEnded: boolean }
type Panel = { isOpen: boolean; run: number; job: Job | null }

let panel: Panel = { isOpen: false, run: 0, job: null }
let jobs = 0
const listeners = new Set<() => void>()
const set = (next: Partial<Panel>) => {
  panel = { ...panel, ...next }
  for (const l of listeners) l()
}

const close = () => set({ isOpen: false, job: panel.job?.isEnded ? null : panel.job })

export const toggleTermPanel = (): void => (panel.isOpen ? close() : set({ isOpen: true, run: panel.run || (panel.job ? 0 : 1) }))

export function runInTermPanel(argv: string[], done: (code: number | null) => void): void {
  set({ isOpen: true, job: { id: ++jobs, argv, done, isEnded: false } })
}

const ended = () => set({ run: 0, isOpen: panel.isOpen && !!panel.job })

const jobEnded = (id: number) => (code: number | null) => {
  const job = panel.job
  if (!job || job.id !== id) return
  set({ job: { ...job, isEnded: true } })
  job.done(code)
}

const KEEP_OPEN = '[data-termpanel-toggle], .scrim, [role=dialog], [role=alertdialog]'

export function useTermPanel(): Panel {
  const [, tick] = useState(0)
  useEffect(() => {
    const l = () => tick(n => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return panel
}

const SHELL: string[] = []

export function TermPanel() {
  const { isOpen, run, job } = useTermPanel()
  const me = useRef<HTMLElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.code !== 'Backquote') return
      e.preventDefault()
      e.stopPropagation()
      toggleTermPanel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  useEffect(() => {
    if (!isOpen) return
    const onDown = (e: PointerEvent) => {
      const target = e.target
      if (!(target instanceof Element) || me.current?.contains(target) || target.closest(KEEP_OPEN)) return
      close()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [isOpen])
  if (!run && !job) return null
  return (
    <aside ref={me} class={`termpanel${isOpen ? ' open' : ''}`} aria-label="Terminal panel" aria-hidden={!isOpen} data-testid="terminal-panel">
      {job && <Term key={`job${job.id}`} argv={job.argv} cwd="" isShown={isOpen} onExit={jobEnded(job.id)} testId="panel-job" />}
      {run > 0 && <Term argv={SHELL} cwd="" isShown={isOpen && !job} onExit={ended} testId="panel-terminal" />}
    </aside>
  )
}
