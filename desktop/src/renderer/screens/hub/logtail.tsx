import { useEffect, useMemo, useState } from 'preact/hooks'
import { type LogSpan, isService } from '../../../../../backend/services/hub/layout.ts'
import { Tone } from '../../../../../backend/services/logs/types.ts'
import { Screen, go, say } from '../../api.ts'
import { DOT, LineText } from '../logs/lines.tsx'
import { type EventRow, type LineRow, RowKind, clock, isReadable, lineRows, nameOf, pathOf, placeOf, podColor, readQuery, serviceName } from '../logs/model.ts'
import { ChoiceList, TONE, levelsOf } from '../logs/path.tsx'
import { setLive, showLine } from '../logs/state.ts'
import { type PaneTime, TimeMode, useStream } from '../logs/stream.ts'
import { LogsTab } from '../logs/tabs.tsx'
import { useTally } from '../logs/tally.ts'
import { VirtualList } from '../logs/virtual.tsx'
import { Empty, Pick } from '../../ui.tsx'
import { type Chrome, Frame, type MenuAct, ShownKind } from './frame.tsx'
import { type WidgetProps, optionOf, spanOf } from './peek.ts'

const LIVE: PaneTime = { mode: TimeMode.Live }
const PLAIN = { query: readQuery('').query, off: new Set<never>(), open: new Set<string>(), hasEvents: true }
const ROW_PX = 18
const PODS_FROM_PX = 520
const SERVICE_AT = 3

const openLive = () => void go({ screen: Screen.Logs, tab: LogsTab.Live })
const sayService = (path: readonly string[]): string => `${serviceName(path)} · ${nameOf(path[0] ?? '')}`

export function LogTail({ chrome }: WidgetProps) {
  const place = optionOf(chrome)
  const [isPicking, setPicking] = useState(false)
  const [turn, setTurn] = useState(0)
  const pick = () => setPicking(true)
  const acts = [{ name: place ? 'Change service' : 'Pick a service', run: pick }]
  if (isPicking) {
    const choose = (path: readonly string[]) => {
      const text = placeOf(path)
      if (!isService(text)) return say({ isOk: false, message: `${path.map(nameOf).join(' / ')} isn’t a service.` })
      setPicking(false)
      if (text !== place) chrome.setOption(text)
    }
    return (
      <Frame chrome={chrome} isLive>
        <Picker start={place ? pathOf(place).slice(0, SERVICE_AT - 1) : []} choose={choose} cancel={() => setPicking(false)} />
      </Frame>
    )
  }
  if (!place) return <Frame chrome={chrome} acts={acts} isLive shown={{ kind: ShownKind.Setup, text: 'No service picked.', act: { name: 'Pick a service', run: pick } }} />
  return <Tail key={`${place} ${turn}`} chrome={chrome} place={place} acts={acts} again={() => setTurn(n => n + 1)} />
}

function Picker({ start, choose, cancel }: { start: string[]; choose: (path: readonly string[]) => void; cancel: () => void }) {
  const [path, setPath] = useState(start)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && cancel()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [])
  const levels = levelsOf(path, true)
  const next = levels.at(-1)
  const step = (to: string[], isOpenable: boolean) => (to.length >= SERVICE_AT || (isReadable(to) && !isOpenable) ? choose(to) : setPath(to))
  return (
    <div class="hw-pick">
      <div class="hw-path">
        {levels.slice(0, -1).map(l => (
          <button type="button" key={l.title} class="link ellipsis" aria-label={`${l.title}: ${l.name}`} onClick={() => setPath([...l.parent])}>
            {l.name} /
          </button>
        ))}
        <b class="ellipsis grow">{isReadable(path) ? 'Choose a service' : next?.name}</b>
        <button type="button" class="link quiet-link sub" onClick={cancel}>
          Cancel
        </button>
      </div>
      <ChoiceList key={placeOf(path)} parent={path} pick={step} title={next?.title ?? 'service'} any={isReadable(path) ? { name: next?.name ?? 'all services', isOn: false, pick: () => choose(path) } : undefined} />
    </div>
  )
}

function Tail({ chrome, place, acts, again }: { chrome: Chrome; place: string; acts: MenuAct[]; again: () => void }) {
  const path = useMemo(() => pathOf(place), [place])
  const [isPaused, setPaused] = useState(false)
  const [isAtEnd, setAtEnd] = useState(true)
  const isFollowing = !isPaused && isAtEnd
  const s = useStream(path, LIVE, !isFollowing)
  const span = spanOf(chrome) as LogSpan
  const tally = useTally(place, s, span)
  const rows = useMemo(() => lineRows(s.lines, PLAIN), [s.lines])
  const hasPods = chrome.px >= PODS_FROM_PX
  const head: Chrome = {
    ...chrome,
    open: () => {
      setLive({ paths: [path], isSplit: false, query: '', off: [], time: LIVE, target: null })
      openLive()
    },
  }
  const shown = rows.length
    ? null
    : s.problem
      ? { kind: ShownKind.Error, text: s.problem, ...(s.isRefused ? { act: { name: 'Try again', run: again } } : {}) }
      : s.isLoading
        ? { kind: ShownKind.Loading }
        : null
  const resume = () => {
    setPaused(!isPaused && isAtEnd)
    setAtEnd(true)
  }
  const spans = chrome.kind.spans ?? []
  const sayCount = (n: number, one: string) => `${n.toLocaleString('en-US')}${tally.isShort ? '+' : ''} ${one}${n === 1 && !tally.isShort ? '' : 's'}`
  return (
    <Frame chrome={head} sub={sayService(path)} acts={acts} shown={shown}>
      <div class="hw-tail">
        {rows.length ? (
          <VirtualList rows={rows} estimate={() => ROW_PX} label={`Logs of ${serviceName(path)}`} isFollowing={isFollowing} onFollow={setAtEnd} layoutKey={String(hasPods)}>
            {row => <TailRow row={row} hasPods={hasPods} path={path} />}
          </VirtualList>
        ) : (
          <div class="hw-msg">
            <Empty>No lines yet.</Empty>
          </div>
        )}
      </div>
      <footer class="hw-strip">
        {s.problem ? (
          <span class="ellipsis" style={{ color: 'var(--danger)' }} title={s.problem}>
            {s.problem}
          </span>
        ) : (
          s.status && (
            <span class="hw-ready ellipsis" title={s.status.say}>
              <span class="dot7" style={{ background: TONE[s.status.tone] }} />
              <span class="ellipsis">{s.status.tone === Tone.Ok && !s.status.rollout && s.status.total > 0 && path[0] !== 'local' ? `${s.status.ready.toLocaleString('en-US')} of ${s.status.total.toLocaleString('en-US')} pods ready` : s.status.say}</span>
            </span>
          )
        )}
        <span class="hw-tally" role="status" title={tally.failed || tally.why || undefined}>
          {tally.failed ? (
            <span style={{ color: 'var(--danger)' }}>Couldn’t count</span>
          ) : tally.isCounting ? (
            <span class="sub">Counting…</span>
          ) : (
            <>
              <span style={{ color: tally.errors ? 'var(--danger)' : 'var(--sub)' }}>{sayCount(tally.errors, 'error')}</span>
              <span style={{ color: tally.warnings ? 'var(--warn)' : 'var(--sub)' }}>{sayCount(tally.warnings, 'warning')}</span>
            </>
          )}
        </span>
        <span class="hw-span">
          <span class="sub">{hasPods ? 'in the last' : 'last'}</span>
          <Pick menu label="Count errors and warnings in the last" value={span} options={spans.map(x => x.id as LogSpan)} names={Object.fromEntries(spans.map(x => [x.id, x.name]))} onChange={chrome.setSpan} />
        </span>
        <span class="grow" />
        <button type="button" class="link quiet-link sub" onClick={resume}>
          {isFollowing ? 'Pause' : 'Resume'}
        </button>
      </footer>
    </Frame>
  )
}

function TailRow({ row, hasPods, path }: { row: LineRow | EventRow; hasPods: boolean; path: string[] }) {
  const l = row.line
  const isEvent = row.kind === RowKind.Event
  const open = () => {
    showLine(l, path)
    openLive()
  }
  return (
    <button type="button" tabIndex={-1} class={`hw-tail-row ${isEvent ? 'event' : l.level}`} title={l.text} onClick={open}>
      <span class="at">{clock(l.at)}</span>
      {hasPods && !isEvent && (
        <span class="pod ellipsis" style={{ color: podColor(l.pod) }}>
          {l.short}
        </span>
      )}
      <span class="dot7" style={{ background: isEvent ? 'var(--warn)' : DOT[l.level] }} />
      <span class="ellipsis">{isEvent ? l.text : <LineText line={l} query={PLAIN.query} />}</span>
      {row.kind === RowKind.Line && row.more > 0 && <span class="more">+{row.more}</span>}
    </button>
  )
}
