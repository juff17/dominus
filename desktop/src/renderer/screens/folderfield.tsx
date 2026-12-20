import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { enc, useApi } from '../api.ts'
import { bare, matching, startedOver, typedPath, under, upFrom } from '../folderpath.ts'
import { Tag } from '../parts.tsx'
import { Tone } from '../states.ts'
import { Chevron, Empty, Hit, ICON, Icon } from '../ui.tsx'

type Folder = { name: string; isRepoRoot: boolean; hasFolders: boolean }
type Inside = { path: string; exists: boolean; isReadable: boolean; folders: Folder[]; files?: { name: string }[] }
type Entry = Folder & { isFile: boolean }
export type Files = 'any' | 'exec'
const SHOWN = 200
const PANEL_GAP = 4

function whyEmpty(d: Inside, q: string, files?: Files): string {
  if (!d.exists) return 'This folder doesn’t exist.'
  if (!d.isReadable) return 'Dominus can’t read this folder.'
  const what = files === 'exec' ? 'program or folder' : files ? 'file or folder' : 'folder'
  if (q) return `No ${what} here has “${q}” in its name.`
  return files === 'exec' ? 'No programs or folders in this one.' : files ? 'Nothing inside this folder.' : 'No folders inside this one.'
}

const entries = (d: Inside | null): Entry[] => (d ? [...d.folders.map(f => ({ ...f, isFile: false })), ...(d.files ?? []).map(f => ({ name: f.name, isRepoRoot: false, hasFolders: false, isFile: true }))] : [])

export function FolderField({ label, value, onChange, onDone, disabled, placeholder, files }: { label: string; value: string; onChange?: (path: string) => void; onDone?: (path: string) => void; disabled?: boolean; placeholder?: string; files?: Files }) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [text, setText] = useState<string | null>(null)
  const [at, setAt] = useState<number | null>(null)
  const isGuess = useRef(false)
  const opened = useRef<string | null>(null)
  const latest = useRef(value)
  if (text === null) latest.current = value
  const isOpen = text !== null && !disabled
  const { dir, q } = typedPath(text ?? '')
  const { data, error } = useApi<Inside>(isOpen ? `/v1/folders/inside?path=${enc(dir)}${files ? `&files=${files}` : ''}` : null)
  const all = matching(entries(data), q)
  const hits = all.slice(0, SHOWN)
  const picked = hits[at ?? (q ? 0 : -1)]
  const up = upFrom(dir)

  useLayoutEffect(() => {
    if (!isOpen) return
    const at = input.current?.closest('.field')?.getBoundingClientRect()
    if (at) panel.current?.style.setProperty('--folder-room', `${Math.max(at.top, innerHeight - at.bottom) - 2 * PANEL_GAP}px`)
    panel.current?.addEventListener('mousedown', e => e.preventDefault())
    panel.current?.showPopover()
  }, [isOpen])
  useEffect(() => {
    if (isGuess.current && data && !data.exists) setText(value)
    if (data) isGuess.current = false
  }, [data])
  useEffect(() => {
    if (at !== null) panel.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  const show = (next: string) => {
    opened.current ??= value
    isGuess.current = false
    setText(next)
    setAt(null)
    latest.current = bare(next)
    onChange?.(latest.current)
  }
  const open = () => {
    if (opened.current !== null) return
    opened.current = value
    isGuess.current = Boolean(value)
    setText(value ? under(bare(value), '') : '')
    setAt(null)
  }
  const close = () => {
    if (opened.current === null) return
    const isChanged = latest.current !== opened.current
    opened.current = null
    setText(null)
    setAt(null)
    if (isChanged) onDone?.(latest.current)
  }
  const goIn = (path: string) => show(under(path, ''))
  const use = (path: string) => {
    show(path)
    close()
  }
  const pick = (f: Entry) => (f.isFile || (!files && (f.isRepoRoot || !f.hasFolders)) ? use : goIn)(under(dir, f.name))

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!isOpen) open()
      else if (hits.length) {
        const now = at ?? (q ? 0 : -1)
        setAt(e.key === 'ArrowDown' ? (now + 1) % hits.length : (Math.max(now, 0) + hits.length - 1) % hits.length)
      }
    } else if (!isOpen) return
    else if (e.key === 'Tab' && !e.shiftKey && picked) {
      e.preventDefault()
      ;(picked.isFile ? show : goIn)(under(dir, picked.name))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (picked) (files && !picked.isFile ? goIn : use)(under(dir, picked.name))
      else close()
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      close()
    }
  }

  const rest = isOpen && picked && q && picked.name.toLowerCase().startsWith(q.toLowerCase()) ? picked.name.slice(q.length) : ''
  return (
    <div class="folder-field">
      <div class="field" aria-disabled={disabled || undefined}>
        <Icon d={files === 'exec' ? ICON.terminal : files ? ICON.file : ICON.folder} size={15} color="var(--dim)" />
        <div class="folder-typed mono">
          <div aria-hidden="true" class="folder-rest">
            <span>{text}</span>
            {rest}
          </div>
          <input
            ref={input}
            role="combobox"
            aria-label={label}
            aria-expanded={isOpen}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={isOpen && picked ? `${id}-${hits.indexOf(picked)}` : undefined}
            autocomplete="off"
            spellcheck={false}
            disabled={disabled}
            placeholder={placeholder}
            value={isOpen ? text : value}
            onFocus={open}
            onClick={open}
            onInput={e => show(startedOver(text ?? '', (e.target as HTMLInputElement).value))}
            onBlur={() => document.activeElement !== input.current && close()}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      {isOpen && (
        <div ref={panel} popover="manual" class="menu folder-menu">
          <div class="cap">
            {files ? 'In' : 'Folders in'} <span class="mono">{dir}</span>
          </div>
          <div class="folder-rows">
            {up && (
              <button type="button" class="menu-opt sub" tabIndex={-1} onClick={() => goIn(up)}>
                <Icon d={ICON.stepUp} size={15} />
                Up one folder
              </button>
            )}
            <div role="listbox" id={`${id}-list`} aria-label={`${files ? 'In' : 'Folders in'} ${dir}`}>
              {hits.map((f, i) => (
                <button type="button" key={`${f.isFile}-${f.name}`} id={`${id}-${i}`} role="option" aria-selected={f === picked} class="menu-opt mono" tabIndex={-1} onClick={() => pick(f)}>
                  <Icon d={!f.isFile ? ICON.folder : files === 'exec' ? ICON.terminal : ICON.file} size={15} color={f.isFile ? 'var(--sub)' : 'var(--dim)'} />
                  <span class="grow ellipsis">
                    <Hit text={f.name} q={q.trim()} />
                  </span>
                  {f.isRepoRoot && <Tag>Git repo</Tag>}
                  <span class="folder-more">{(f.hasFolders || (files && !f.isFile)) && <Chevron isShut />}</span>
                </button>
              ))}
            </div>
            {data && !hits.length && <Empty isSmall>{whyEmpty(data, q.trim(), files)}</Empty>}
            {error && (
              <Empty isSmall>
                <span class="in-tone" data-tone={Tone.Danger}>
                  Couldn’t read the folder: {error}
                </span>
              </Empty>
            )}
            {all.length > SHOWN && <Empty isSmall>{`${all.length - SHOWN} more. Type to narrow the list.`}</Empty>}
          </div>
          <div class="key-hints">
            <span>
              <kbd>Tab</kbd> {files ? 'fill in' : 'go into the folder'}
            </span>
            <span>
              <kbd>↑ ↓</kbd> move
            </span>
            <span>
              <kbd>Enter</kbd> use it
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
