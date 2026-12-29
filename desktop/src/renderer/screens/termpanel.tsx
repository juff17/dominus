import { useEffect, useRef } from 'preact/hooks'
import { IconButton } from '../button.tsx'
import { changes } from '../effects.ts'
import { ICON } from '../icons.tsx'
import { Tabs } from '../parts.tsx'
import { NO_TERMS, type Panel, type PanelTerm, ended, hidden, withJob, withShell, without } from '../termtabs.ts'
import { Term } from './terminal.tsx'

let panel = NO_TERMS
let opened = 0
const stateChanges = changes()
const set = (next: Panel) => {
  panel = next
  stateChanges.tell()
}
const nextId = () => String(++opened)

const hide = () => set(hidden(panel))
const addShell = () => set(withShell(panel, nextId()))
const pick = (id: string) => set({ ...panel, at: id })

export const toggleTermPanel = (): void => {
  if (panel.isOpen) hide()
  else if (panel.terms.length) set({ ...panel, isOpen: true })
  else addShell()
}

export function runInTermPanel(name: string, argv: string[], done: (code: number | null) => void): void {
  set(withJob(panel, { id: nextId(), name, argv, done }))
}

function closeTerm(id: string): void {
  const term = panel.terms.find(t => t.id === id)
  set(without(panel, id))
  if (term && !term.isEnded) term.done?.(null)
}

function onEnd(t: PanelTerm, code: number | null): void {
  set(t.done ? ended(panel, t.id) : without(panel, t.id))
  t.done?.(code)
}

const KEEP_OPEN = '[data-termpanel-toggle], .scrim, [role=dialog], [role=alertdialog]'

export function useTermPanel(): Panel {
  stateChanges.useChanges()
  return panel
}

export function TermPanel() {
  const { isOpen, at, terms } = useTermPanel()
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
      hide()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [isOpen])
  if (!terms.length) return null
  return (
    <aside ref={me} class={`termpanel${isOpen ? ' open' : ''}`} aria-label="Terminal panel" aria-hidden={!isOpen} data-testid="terminal-panel">
      <div class="term-tabs" role="toolbar" aria-label="Terminal tabs" onMouseDown={e => e.preventDefault()}>
        <Tabs label="Terminals" at={at} tabs={terms} onPick={pick} onClose={closeTerm} />
        <IconButton icon={ICON.plus} label="New terminal" onClick={addShell} />
      </div>
      {terms.map(t => (
        <Term key={t.id} argv={t.argv} cwd="" isShown={isOpen && t.id === at} onExit={code => onEnd(t, code)} testId={t.done ? 'panel-job' : 'panel-terminal'} />
      ))}
    </aside>
  )
}
