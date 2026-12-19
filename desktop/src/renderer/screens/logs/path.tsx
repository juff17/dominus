import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Choice, type Choices, type Status, Tone } from '../../../../../backend/services/logs/types.ts'
import { enc, useApi } from '../../api.ts'
import { ICON, Icon, autoFocus } from '../../ui.tsx'
import { isLocal, isReadable, nameOf, pathOf, placeOf, serviceDepth } from './model.ts'
import { Pop } from './pop.tsx'

export const TONE: Record<Tone, string> = { ok: 'var(--green)', warn: 'var(--peach)', bad: 'var(--red)', off: 'var(--overlay0)' }

type Level = { name: string; title: string; parent: readonly string[]; isSet: boolean }
const LEVELS = { docker: ['Where', 'Project', 'Service', 'Container'], kube: ['Where', 'Namespace', 'Workload', 'Pod', 'Container'] }
const ANY: Record<string, string> = { Service: 'all services', Container: 'all containers', Pod: 'all pods' }

export function levelsOf(path: readonly string[], hasBelow: boolean): Level[] {
  const names = isLocal(path) ? LEVELS.docker : LEVELS.kube
  const set = path.map((seg, i): Level => ({ name: nameOf(seg), title: names[i] ?? '', parent: path.slice(0, i), isSet: true }))
  const next = names[path.length]
  if (!next || !hasBelow) return set
  return [...set, { name: isReadable(path) ? (ANY[next] ?? 'all') : path.length ? `Choose a ${next.toLowerCase()}` : 'Choose where to read logs', title: next, parent: [...path], isSet: false }]
}

const hasMore = (path: readonly string[], status: Status | null): boolean => {
  if (isLocal(path)) return path.length < 3 || (path.length === 3 && (status?.total ?? 0) > 1)
  return path.length < 4 || path.length === 4
}

export function Path({ path, status, onPick, open, onOpen }: { path: readonly string[]; status: Status | null; onPick: (path: string[]) => void; open: number | null; onOpen: (level: number | null) => void }) {
  const levels = levelsOf(path, hasMore(path, status))
  const line = useRef<HTMLDivElement>(null)
  const [isShort, setShort] = useState(false)
  const fit = () => {
    const el = line.current
    if (el) setShort(el.scrollWidth > el.clientWidth + 1)
  }
  useLayoutEffect(fit)
  useEffect(() => {
    if (!line.current) return
    const ro = new ResizeObserver(fit)
    ro.observe(line.current)
    return () => ro.disconnect()
  }, [])
  const full = path.map(nameOf).join(' / ')
  const leaf = path.length - 1
  const isCut = isShort && leaf > 1
  const shown = levels.map((_, i) => i).filter(i => !isCut || i === 0 || i >= leaf || i === open)
  const between = levels.slice(1, leaf)
  const service = Math.min(path.length, 3) - 1
  return (
    <div class="log-path" title={full || undefined} data-testid="log-path">
      <div ref={line} class="log-path-line" aria-hidden="true">
        {levels.map((l, i) => (
          <span key={l.title} class="log-seg">
            {i === 0 && <span class="dot7" />}
            {l.name}
            {i < levels.length - 1 ? ' /' : ''}
          </span>
        ))}
      </div>
      <div class="log-segs">
      {shown.map((i, at) => {
        const l = levels[i] as Level
        return (
          <span key={l.title} class={`log-seg-box${i === service ? ' service' : ''}`}>
            {at > 0 && <span class="log-slash">/</span>}
            {isCut && at === 1 && (
              <Pop
                label="The rest of the path"
                width={300}
                isOpen={open === -1}
                onOpen={o => onOpen(o ? -1 : null)}
                button={({ isOpen, toggle }) => (
                  <>
                    <button type="button" class="log-seg rest" aria-label={`Levels in between: ${between.map(x => x.name).join(', ')}`} aria-expanded={isOpen} onClick={toggle}>
                      …
                    </button>
                    <span class="log-slash">/</span>
                  </>
                )}
              >
                {() =>
                  between.map((x, k) => (
                    <button type="button" key={x.title} class="log-row" onClick={() => onOpen(k + 1)}>
                      <span class="sub" style={{ width: 80, flexShrink: 0 }}>
                        {x.title}
                      </span>
                      <span class="ellipsis grow">{x.name}</span>
                    </button>
                  ))
                }
              </Pop>
            )}
            <Pop
              label={`Choose a ${l.title.toLowerCase()}`}
              width={340}
              isOpen={open === i}
              onOpen={o => onOpen(o ? i : null)}
              button={({ isOpen, toggle }) => (
                <button type="button" class={`log-seg${i === service ? ' service' : ''}${l.isSet ? '' : ' any'}`} aria-label={`${l.title}: ${l.name}`} aria-expanded={isOpen} onClick={toggle}>
                  {i === 0 && <span class="dot7" style={{ background: !path.length ? 'var(--overlay0)' : isLocal(path) ? 'var(--green)' : 'var(--peach)' }} />}
                  <span class="ellipsis">{l.name}</span>
                </button>
              )}
            >
              {() => <Level level={l} path={path} index={i} onPick={onPick} onOpen={onOpen} />}
            </Pop>
          </span>
        )
      })}
      </div>
    </div>
  )
}

function Level({ level, path, index, onPick, onOpen }: { level: Level; path: readonly string[]; index: number; onPick: (path: string[]) => void; onOpen: (level: number | null) => void }) {
  const pick = (next: string[], isOpenable: boolean) => {
    onPick(next)
    onOpen(isReadable(next) || !isOpenable ? null : next.length)
  }
  return <ChoiceList parent={level.parent} current={path[index]} pick={pick} any={index >= serviceDepth(path) && ANY[level.title] ? { name: ANY[level.title] ?? '', isOn: !level.isSet, pick: () => pick([...level.parent], false) } : undefined} title={level.title} />
}

export function ChoiceList({ parent, current, pick, any, title }: { parent: readonly string[]; current?: string; pick: (path: string[], isOpenable: boolean) => void; any?: { name: string; isOn: boolean; pick: () => void }; title: string }) {
  const [find, setFind] = useState('')
  const [isEntered, setEntered] = useState(false)
  const { data, isLoading, error } = useApi<Choices>(`/v1/logs/places${parent.length ? `?path=${enc(placeOf(parent))}` : ''}`)
  const q = find.trim().toLowerCase()
  const list = (data?.choices ?? []).filter(c => !q || `${c.name} ${c.sub} ${c.id}`.toLowerCase().includes(q))
  const typed = find.trim().includes('/') ? pathOf(find.trim().replace(/\s*\/\s*/g, '/')) : /^[a-z0-9][\w.-]*$/.test(q) && parent.length === 1 && !isLocal(parent) && !list.length ? [...parent, q] : null
  const submit = () => {
    const only = list[0]
    if (only && q && list.length === 1) pick(pathOf(only.path), only.isOpenable)
    else if (typed) pick(typed, true)
    else if (only && q) pick(pathOf(only.path), only.isOpenable)
    else if (!data) setEntered(true)
  }
  useEffect(() => {
    if (!isEntered || !data) return
    setEntered(false)
    submit()
  }, [isEntered, data])
  return (
    <>
      <label class="log-find">
        <Icon d={ICON.search} size={14} width={2} />
        <input ref={autoFocus} aria-label={`Find a ${title.toLowerCase()}`} placeholder={parent.length ? `Find in ${nameOf(parent.at(-1) ?? '')}` : 'Find a context, or type a whole path'} value={find} onInput={e => setFind((e.target as HTMLInputElement).value)} onKeyDown={e => e.key === 'Enter' && submit()} />
      </label>
      <div class="log-list">
        {any && !q && <Row name={any.name} meta="merged by time" tone={Tone.Ok} isOn={any.isOn} onClick={any.pick} />}
        {list.map(c => (
          <Row key={c.id} name={c.name} sub={c.sub} meta={c.meta} tone={c.tone} isOn={c.id === current} isDeep={c.isOpenable && !c.isReadable} onClick={() => pick(pathOf(c.path), c.isOpenable)} />
        ))}
        {typed && <Row name={`Open ${typed.map(nameOf).join(' / ')}`} tone={Tone.Off} onClick={() => pick(typed, true)} />}
        {!data && isLoading && <span class="log-hint">Looking…</span>}
        {(data?.problem || error) && <span class="log-hint bad">{data?.problem ?? error}</span>}
        {data && !data.problem && !list.length && !typed && <span class="log-hint">{q ? 'Nothing has that name.' : 'Nothing here.'}</span>}
      </div>
      {data?.note && <div class="log-foot">{data.note}</div>}
    </>
  )
}

function Row({ name, sub = '', meta = '', tone, isOn = false, isDeep = false, onClick }: Partial<Pick<Choice, 'sub' | 'meta'>> & { name: string; tone: Tone; isOn?: boolean; isDeep?: boolean; onClick: () => void }) {
  return (
    <button type="button" class="log-row" aria-current={isOn ? 'true' : undefined} title={[name, sub, meta].filter(Boolean).join(' · ')} onClick={onClick}>
      <span class="dot7" style={{ background: TONE[tone] }} />
      <span class="ellipsis grow">
        {name} <span class="sub small">{sub}</span>
      </span>
      {meta && (
        <span class="ellipsis small meta" style={{ color: tone === Tone.Warn || tone === Tone.Bad ? TONE[tone] : undefined }}>
          {meta}
        </span>
      )}
      <span aria-hidden="true" class="muted" style={{ width: 8 }}>
        {isDeep ? '›' : ''}
      </span>
    </button>
  )
}
