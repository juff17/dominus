import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Choice, type Choices, type Status, Tone } from '../../../../../backend/services/logs/types.ts'
import { enc, useApi } from '../../api.ts'
import { Banner } from '../../parts.tsx'
import { Tone as Look, colorOf } from '../../states.ts'
import { Empty, ICON, Icon, autoFocus } from '../../ui.tsx'
import { couldntRead } from '../../read-names.ts'
import { isLocal, isReadable, nameOf, pathOf, placeOf, serviceDepth } from './model.ts'
import { Pop } from './pop.tsx'

export const LOOK: Record<Tone, Look> = { ok: Look.Ok, warn: Look.Warn, bad: Look.Danger, off: Look.Quiet }
export const TONE: Record<Tone, string> = { ok: colorOf(LOOK.ok), warn: colorOf(LOOK.warn), bad: colorOf(LOOK.bad), off: colorOf(LOOK.off) }

type Level = { name: string; title: string; parent: readonly string[]; isSet: boolean }
const LEVELS = { docker: ['Where', 'Project', 'Service', 'Container'], kube: ['Where', 'Namespace', 'Workload', 'Pod', 'Container'] }
const ANY: Record<string, string> = { Service: 'all services', Container: 'all containers', Pod: 'all pods' }

const WHERE = 'Where'
const manyOf = (title: string): string => (title === WHERE ? 'contexts' : `${title.toLowerCase()}s`)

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
                    <button type="button" key={x.title} class="menu-opt" onClick={() => onOpen(k + 1)}>
                      <span class="sub log-level">{x.title}</span>
                      <span class="ellipsis grow">{x.name}</span>
                    </button>
                  ))
                }
              </Pop>
            )}
            <Pop
              label={`Choose a ${l.title.toLowerCase()}`}
              width={360}
              isOpen={open === i}
              onOpen={o => onOpen(o ? i : null)}
              button={({ isOpen, toggle }) => (
                <button type="button" class={`log-seg${i === service ? ' service' : ''}${l.isSet ? '' : ' any'}`} aria-label={`${l.title}: ${l.name}`} aria-expanded={isOpen} onClick={toggle}>
                  {i === 0 && <span class="dot7" style={{ background: path.length ? 'var(--sub)' : 'var(--faint)' }} />}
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
  const many = manyOf(title)
  const problem = data?.problem ?? error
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
      <label class="field log-find">
        <Icon d={ICON.search} size={14} width={2} />
        <input ref={autoFocus} aria-label={`Filter ${many}`} placeholder={parent.length ? `Filter ${many}` : `Filter ${many}, or type a whole path`} value={find} onInput={e => setFind((e.target as HTMLInputElement).value)} onKeyDown={e => e.key === 'Enter' && submit()} />
      </label>
      <div class="log-list">
        {any && !q && <Row name={any.name} meta="merged by time" tone={Tone.Ok} isOn={any.isOn} isMenu onClick={any.pick} />}
        {list.map(c => (
          <Row key={c.id} name={c.name} sub={c.sub} meta={c.meta} tone={c.tone} isOn={c.id === current} isMenu={current !== undefined || any !== undefined} isDeep={c.isOpenable && !c.isReadable} onClick={() => pick(pathOf(c.path), c.isOpenable)} />
        ))}
        {typed && <Row name={`Open ${typed.map(nameOf).join(' / ')}`} tone={Tone.Off} onClick={() => pick(typed, true)} />}
        {!data && isLoading && <Empty isSmall>Reading the {many}…</Empty>}
        {problem && (
          <Banner tone={Look.Danger} isSmall role="alert">
            {couldntRead(`the ${many}`, problem)}
          </Banner>
        )}
        {data && !data.problem && !list.length && !typed && <Empty isSmall>{q ? `No ${title === WHERE ? 'context' : title.toLowerCase()} matches “${find.trim()}”.` : `No ${many} here.`}</Empty>}
      </div>
      {data?.note && <div class="log-foot">{data.note}</div>}
    </>
  )
}

function Row({ name, sub = '', meta = '', tone, isOn = false, isMenu = false, isDeep = false, onClick }: Partial<Pick<Choice, 'sub' | 'meta'>> & { name: string; tone: Tone; isOn?: boolean; isMenu?: boolean; isDeep?: boolean; onClick: () => void }) {
  return (
    <button type="button" class="menu-opt" {...(isMenu ? { role: 'menuitemradio', 'aria-checked': isOn } : {})} title={[name, sub, meta].filter(Boolean).join(' · ')} onClick={onClick}>
      <span class="dot7" style={{ background: TONE[tone] }} />
      <span class="ellipsis grow">
        {name} <span class="sub small">{sub}</span>
      </span>
      {meta && (
        <span class="ellipsis small log-meta" style={{ color: tone === Tone.Warn || tone === Tone.Bad ? TONE[tone] : undefined }}>
          {meta}
        </span>
      )}
      {isDeep && <Icon d={ICON.right} size={12} width={2.2} color="var(--muted)" />}
    </button>
  )
}
