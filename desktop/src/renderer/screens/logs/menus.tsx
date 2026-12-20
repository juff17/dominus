import { useEffect, useRef, useState } from 'preact/hooks'
import { RolloutState, type Status, Tone, type UnitGroup } from '../../../../../backend/services/logs/types.ts'
import { act, call, currentNav, enc, messageOf, useIdempotencyKey, useOnce } from '../../api.ts'
import { PromptBox, SubmitOn } from '../../dictation/promptbox.tsx'
import { ICON, Icon, Search } from '../../ui.tsx'
import { type FieldNode, type Level, type LogLine, fieldTree, isLocal, isReadable, moment, placeOf, sayField, serviceName, termFor, withTerm } from './model.ts'
import { TONE } from './path.tsx'
import { Align, Pop } from './pop.tsx'
import { type PaneTime, TimeMode } from './stream.ts'

const EVERY_MS = 10_000
type Details = { details: { status: Status; groups: UnitGroup[] } | null; reach: number | null }

export function Pods({ path, status, isOpen, onOpen, onPick }: { path: readonly string[]; status: Status | null; isOpen: boolean; onOpen: (o: boolean) => void; onPick: (path: string[]) => void }) {
  if (!status) return null
  return (
    <Pop
      label="Pods"
      width={400}
      isOpen={isOpen}
      onOpen={onOpen}
      button={({ toggle }) => (
        <button type="button" class="log-btn pods" aria-label={`Pods: ${status.say}`} aria-expanded={isOpen} title={status.following ? `Following ${status.following.n} of ${status.following.of} containers` : undefined} onClick={toggle} style={{ color: status.tone === Tone.Warn || status.tone === Tone.Bad ? TONE[status.tone] : undefined }}>
          <span class="ellipsis">{status.say}</span>
          {status.following && (
            <span class="sub small wide-only">
              following {status.following.n} of {status.following.of.toLocaleString('en-US')}
            </span>
          )}
          <Icon d={ICON.down} size={11} width={2.4} />
        </button>
      )}
    >
      {() => <PodList path={path} status={status} onPick={onPick} />}
    </Pop>
  )
}

function PodList({ path, status, onPick }: { path: readonly string[]; status: Status; onPick: (path: string[]) => void }) {
  const service = path.slice(0, 3)
  const [find, setFind] = useState('')
  const [groups, setGroups] = useState<UnitGroup[] | null>(null)
  const [why, setWhy] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    let isGone = false
    let isReading = false
    const read = async () => {
      if (isReading) return
      isReading = true
      const r = await call<Details>('GET', `/v1/logs/status?${new URLSearchParams({ place: placeOf(service), pods: 'true', ...(find ? { find } : {}) })}`)
      isReading = false
      if (isGone) return
      if (r.status === 200) setGroups(r.body.details?.groups ?? [])
      setWhy(r.status === 200 ? '' : messageOf(r).message)
    }
    const first = setTimeout(() => void read(), find ? 200 : 0)
    const every = setInterval(() => void read(), EVERY_MS)
    return () => {
      isGone = true
      clearTimeout(first)
      clearInterval(every)
    }
  }, [placeOf(service), find])
  const r = status.rollout
  const total = Math.max(1, (groups ?? []).reduce((n, g) => n + g.count, 0))
  const shownOpen = open ?? groups?.[0]?.id
  return (
    <div class="log-pods">
      <div class="log-pods-head">
        <b>{r ? `Rolling out ${r.version || 'a new version'}` : serviceName(path)}</b>
        <span class="sub">{r ? `${r.updated.toLocaleString('en-US')} of ${r.want.toLocaleString('en-US')} replaced, ${r.ready.toLocaleString('en-US')} ready${r.state === RolloutState.Stalled ? ', stalled' : ''}` : status.say}</span>
        {status.following && (
          <span class="sub small">
            Dominus follows {status.following.n} of its {status.following.of.toLocaleString('en-US')} containers, the ones with problems first. Pick a pod to follow it.
          </span>
        )}
        {groups && groups.length > 0 && !find && (
          <span class="log-bar" aria-hidden="true">
            {groups.map(g => (
              <span key={g.id} style={{ flexGrow: g.count / total, background: TONE[g.tone] }} />
            ))}
          </span>
        )}
      </div>
      <div style={{ padding: '0 4px 6px' }}>
        <Search label="Find a pod" value={find} onInput={setFind} />
      </div>
      <div class="log-list">
        {groups && groups.length > 0 && (
          <button type="button" class="log-row" aria-current={path.length <= 3} onClick={() => onPick(service)}>
            <span class="grow" style={{ fontWeight: 500 }}>
              {isLocal(path) ? 'All containers' : 'All pods'}
            </span>
            {path.length <= 3 && <Icon d={ICON.check} size={12} width={2.4} />}
          </button>
        )}
        {groups?.map(g => {
          const isOn = find ? true : shownOpen === g.id
          return (
            <div key={g.id}>
              <button type="button" class="log-row" aria-expanded={isOn} onClick={() => setOpen(isOn ? '' : g.id)}>
                <Icon d={isOn ? ICON.down : 'M9 6l6 6-6 6'} size={10} width={2.6} />
                <span class="dot7" style={{ background: TONE[g.tone] }} />
                <span class="grow" style={{ fontWeight: 500 }}>
                  {g.name}
                </span>
                <span class="sub">{g.count.toLocaleString('en-US')}</span>
              </button>
              {isOn && (
                <div style={{ paddingLeft: 25 }}>
                  {g.pods.map(p => (
                    <button type="button" key={p.pod} class="log-row thin" title={p.pod} aria-current={path[3] === p.pod} onClick={() => onPick(isLocal(path) ? pathForContainer(path, p) : [...service, p.pod])}>
                      <span class="mono ellipsis" style={{ fontSize: 'var(--text-sm)', maxWidth: 130 }}>
                        {p.short}
                      </span>
                      <span class="ellipsis grow sub">{p.say}</span>
                      <span class="sub small">{p.age}</span>
                    </button>
                  ))}
                  {g.count > g.pods.length && <span class="log-hint">and {(g.count - g.pods.length).toLocaleString('en-US')} more: find one by name</span>}
                </div>
              )}
            </div>
          )
        })}
        {groups?.length === 0 && <span class="log-hint">{find ? 'No pod has that in its name.' : 'No pods right now.'}</span>}
        {!groups && !why && <span class="log-hint">Looking…</span>}
        {why && <span class="log-hint bad">{why}</span>}
      </div>
    </div>
  )
}

const pathForContainer = (path: readonly string[], p: { pod: string; short: string }): string[] => (path.length >= 3 ? [...path.slice(0, 3), p.pod] : [...path.slice(0, 2), p.short.replace(/-\d+$/, '')])

const NAMES: readonly [Level, string, string][] = [
  ['error', 'Error', 'var(--danger)'],
  ['warn', 'Warn', 'var(--warn)'],
  ['info', 'Info', 'var(--info)'],
  ['debug', 'Debug', 'var(--dim)'],
]

export function Filter({ text, error, onText, off, onOff, lines, isOpen, onOpen }: { text: string; error: string; onText: (t: string) => void; off: ReadonlySet<Level>; onOff: (l: Level) => void; lines: () => readonly LogLine[]; isOpen: boolean; onOpen: (o: boolean) => void }) {
  return (
    <div class="log-filter">
      <Pop
        label="Levels and fields"
        width={420}
        align={Align.Right}
        isOpen={isOpen}
        onOpen={onOpen}
        button={({ toggle }) => (
          <div class={`log-input${error ? ' bad' : ''}`} title={error || undefined}>
            <Icon d={ICON.search} size={14} width={2} />
            <input class="mono" aria-label="Filter these logs" aria-invalid={error ? true : undefined} placeholder="Filter: text, /regex/ or job.scale:4" value={text} onInput={e => onText((e.target as HTMLInputElement).value)} onKeyDown={e => e.key === 'Escape' && text && (e.stopPropagation(), onText(''))} />
            {error && <span class="small bad-text ellipsis">{error}</span>}
            {text && (
              <button type="button" class="log-mini" aria-label="Clear the filter" onClick={() => onText('')}>
                <Icon d={ICON.close} size={11} width={2.2} />
              </button>
            )}
            <button type="button" class="log-mini" aria-label={off.size ? `Levels and fields, ${off.size} levels hidden` : 'Levels and fields'} aria-expanded={isOpen} onClick={toggle} style={{ color: off.size ? 'var(--accent)' : undefined }}>
              <Icon d={ICON.down} size={11} width={2.4} />
            </button>
          </div>
        )}
      >
        {() => <Fields lines={lines()} off={off} onOff={onOff} onPick={(path, value) => onText(withTerm(text, termFor(path, value)))} />}
      </Pop>
    </div>
  )
}

function Fields({ lines, off, onOff, onPick }: { lines: readonly LogLine[]; off: ReadonlySet<Level>; onOff: (l: Level) => void; onPick: (path: string, value: string) => void }) {
  const [tree] = useState(() => fieldTree(lines))
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = (path: string) => setOpen(o => (o.has(path) ? new Set([...o].filter(p => p !== path)) : new Set([...o, path])))
  const node = (n: FieldNode, depth: number) => {
    const isOn = open.has(n.path)
    return (
      <div key={n.path}>
        <button type="button" class="log-row thin mono field" aria-expanded={isOn} title={n.path} onClick={() => toggle(n.path)} style={{ paddingLeft: 6 + depth * 14 }}>
          <Icon d={isOn ? ICON.down : 'M9 6l6 6-6 6'} size={9} width={2.8} />
          <span style={{ flexShrink: 0, maxWidth: '50%' }} class="ellipsis">
            {n.name}
          </span>
          <span class="ellipsis grow sub" style={{ textAlign: 'right', fontSize: 'var(--text-sm)' }}>
            {sayField(n)}
          </span>
        </button>
        {isOn && n.children.map(c => node(c, depth + 1))}
        {isOn &&
          n.values.map(v => (
            <button type="button" key={v.value} class="log-row thin mono value" title={`Show only ${n.path} ${v.value}`} onClick={() => onPick(n.path, v.value)} style={{ paddingLeft: 24 + depth * 14 }}>
              <span class="ellipsis grow">{v.value || '(empty)'}</span>
              <span class="sub">{v.count}</span>
            </button>
          ))}
      </div>
    )
  }
  return (
    <div class="log-fields">
      <fieldset aria-label="Levels" class="log-levels">
        {NAMES.map(([id, name, color]) => (
          <button type="button" key={id} aria-pressed={!off.has(id)} onClick={() => onOff(id)}>
            <span class="dot7" style={{ background: color }} />
            {name}
          </button>
        ))}
      </fieldset>
      <span class="log-cap">Fields in these logs</span>
      <div class="log-list">
        {tree.map(n => node(n, 0))}
        {!tree.length && <span class="log-hint">These lines have no fields: no JSON, and nothing like key=value.</span>}
      </div>
    </div>
  )
}

const MIN = 60_000
const local = (ms: number): string => new Date(ms - new Date(ms).getTimezoneOffset() * MIN).toISOString().slice(0, 16)

const sayTime = (t: PaneTime): string => (t.mode === TimeMode.Live ? 'Live' : t.mode === TimeMode.Previous ? 'Before the restart' : `${moment(t.from)} to ${t.to ? moment(t.to) : 'now'}`)

export function Time({ time, onTime, path, status, isOpen, onOpen, onPick }: { time: PaneTime; onTime: (t: PaneTime) => void; path: readonly string[]; status: Status | null; isOpen: boolean; onOpen: (o: boolean) => void; onPick: (path: string[]) => void }) {
  const isLive = time.mode === TimeMode.Live
  return (
    <Pop
      label="Time"
      width={310}
      align={Align.Right}
      isOpen={isOpen}
      onOpen={onOpen}
      button={({ toggle }) => (
        <button type="button" class="log-btn" aria-label={`Time: ${sayTime(time)}`} aria-expanded={isOpen} onClick={toggle} style={{ color: isLive ? 'var(--accent)' : 'var(--caution)', fontWeight: 600 }}>
          {isLive && <span class="dot7" style={{ background: 'var(--accent)' }} />}
          <span class="ellipsis">{sayTime(time)}</span>
          <Icon d={ICON.down} size={11} width={2.4} />
        </button>
      )}
    >
      {() => <Times time={time} path={path} status={status} pick={t => (onTime(t), onOpen(false))} onPick={onPick} />}
    </Pop>
  )
}

function Times({ time, path, status, pick, onPick }: { time: PaneTime; path: readonly string[]; status: Status | null; pick: (t: PaneTime) => void; onPick: (path: string[]) => void }) {
  const now = Date.now()
  const [isCustom, setCustom] = useState(false)
  const [from, setFrom] = useState(local(now - 60 * MIN))
  const [to, setTo] = useState(local(now))
  const [reach, setReach] = useState<number | null | undefined>(undefined)
  useEffect(() => {
    if (!isReadable(path)) return setReach(null)
    setReach(undefined)
    let isGone = false
    void call<Details>('GET', `/v1/logs/status?reach=true&place=${enc(placeOf(path))}`).then(r => {
      if (!isGone) setReach(r.status === 200 ? r.body.reach : null)
    })
    return () => {
      isGone = true
    }
  }, [placeOf(path)])
  const since = (at: number): PaneTime => ({ mode: 'range', from: at, to: null })
  const crashed = !isLocal(path) ? (status?.notReady.find(p => /restart/.test(p.say)) ?? status?.restarted ?? null) : null
  const started = status?.rollout?.startedAt
  const rows: { name: string; sub: string; isOn?: boolean; run: () => void }[] = [
    { name: 'Live', sub: 'follows new lines', isOn: time.mode === TimeMode.Live, run: () => pick({ mode: 'live' }) },
    { name: 'Last 15 minutes', sub: '', run: () => pick(since(now - 15 * MIN)) },
    { name: 'Last hour', sub: '', run: () => pick(since(now - 60 * MIN)) },
    ...(started ? [{ name: 'Since this rollout', sub: moment(started), run: () => pick(since(started)) }] : []),
    ...(status?.restarted ? [{ name: `Since ${status.restarted.short} restarted`, sub: moment(status.restarted.at), run: () => pick(since((status.restarted?.at ?? now) - 5000)) }] : []),
    ...(crashed
      ? [
          {
            name: `Before ${crashed.short} restarted`,
            sub: 'its previous run',
            run: () => {
              if (path.length < 4) onPick([...path.slice(0, 3), crashed.pod])
              pick({ mode: 'previous' })
            },
          },
        ]
      : []),
  ]
  const a = Date.parse(from)
  const b = Date.parse(to)
  const isBad = !(a < b)
  return (
    <>
      {rows.map(r => (
        <button type="button" key={r.name} class="log-row" aria-current={r.isOn ? 'true' : undefined} onClick={r.run}>
          <span class="ellipsis grow">{r.name}</span>
          <span class="sub small">{r.sub}</span>
        </button>
      ))}
      <button type="button" class="log-row" aria-expanded={isCustom} onClick={() => setCustom(c => !c)}>
        <span class="grow">Pick a time…</span>
      </button>
      {isCustom && (
        <form
          class="log-times"
          onSubmit={e => {
            e.preventDefault()
            if (!isBad) pick({ mode: 'range', from: a, to: b })
          }}
        >
          <label>
            From
            <input class="field" type="datetime-local" value={from} onInput={e => setFrom((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            To
            <input class="field" type="datetime-local" value={to} onInput={e => setTo((e.target as HTMLInputElement).value)} />
          </label>
          <button type="submit" class="b b-fill" disabled={isBad}>
            Show
          </button>
        </form>
      )}
      <div class="log-foot">{reach === undefined ? 'Looking how far back they go…' : reach ? `These logs go back to ${moment(reach)}. Older lines need a log store.` : 'How far back these logs go isn’t known.'}</div>
    </>
  )
}

const UNTIL: readonly [string, string, number][] = [
  ['stop', 'Until I stop it', 0],
  ['1h', 'For 1 hour', 60],
  ['4h', 'For 4 hours', 240],
  ['24h', 'For a day', 1440],
]

type StartWatch = { prompt: string; place: string; selection?: string; until: number | null }
export function WatchForm({ place, from, selection, label, typed = '', onTyped, onStarted, isBig = false, focus = 0 }: { place: string; from: string; selection?: string; label?: string; typed?: string; onTyped?: (text: string) => void; onStarted: (id: string) => void; isBig?: boolean; focus?: number }) {
  const [text, setTextState] = useState(selection ? 'Tell me if this happens again.' : typed)
  const setText = (next: string) => {
    setTextState(next)
    onTyped?.(next)
  }
  const [until, setUntil] = useState('stop')
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const box = useRef<HTMLTextAreaElement>(null)
  const focused = useRef(focus)
  useEffect(() => {
    if (focus === focused.current && isBig) return
    focused.current = focus
    box.current?.focus()
  }, [focus])
  const start = () =>
    once(async () => {
      const from = currentNav().route
      const mins = UNTIL.find(u => u[0] === until)?.[2] ?? 0
      const body: StartWatch = { prompt: text.trim(), place, ...(selection ? { selection } : {}), until: mins ? Math.floor(Date.now() / MIN) * MIN + mins * MIN : null }
      const r = await act('POST', '/v1/watchers', body, keyOf(body))
      if (r.isOk && currentNav().route === from) onStarted(String((r.body as { name?: string }).name ?? ''))
    })
  return (
    <form
      class={`log-watchform${isBig ? ' big' : ''}`}
      aria-label="Start a watcher"
      onSubmit={e => {
        e.preventDefault()
        if (text.trim() && !busy) void start()
      }}
    >
      <PromptBox box={box} label="What should I watch?" placeholder="What should I watch?" rows={isBig ? 1 : 3} maxLength={4000} value={text} onChange={setText} submitOn={SubmitOn.Enter} onSubmit={() => text.trim() && !busy && void start()}>
        {label && <span class="mono small log-ask">[{label}]</span>}
      </PromptBox>
      <div class="log-watchfoot">
        <span class="sub grow">{from}</span>
        <select class="field" aria-label="How long" value={until} onChange={e => setUntil((e.target as HTMLSelectElement).value)}>
          {UNTIL.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <button type="submit" class="b b-fill b-big" disabled={busy || !text.trim()}>
          {busy ? 'Starting…' : 'Start'}
        </button>
      </div>
    </form>
  )
}
