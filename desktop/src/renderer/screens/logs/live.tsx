import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Status, Tone } from '../../../../../backend/services/logs/types.ts'
import { D, Screen, go, messageOf, say, useLive } from '../../api.ts'
import { send as request, useGotCurrent } from '../../endpoints.ts'
import { useAdjust } from '../../effects.ts'
import { mayLeave } from '../../leaving.ts'
import { Banner, CloseButton } from '../../parts.tsx'
import { Tone as Look } from '../../states.ts'
import { ICON } from '../../icons.tsx'
import { Empty } from '../../ui.tsx'
import { LogsChat, useChat } from './chat.tsx'
import { sendTo } from './queue.ts'
import { type Comment, CommentCard, CommentDraft, CommentState, type LineActions, LogRow, Pair, Toolbar } from './lines.tsx'
import { Filter, Pods, Time, WatchForm } from './menus.tsx'
import { Problem } from './problem.tsx'
import { type EventRow, type Level, type LineRow, type LogLine, type PairRow, type Row, RowKind, envOfLine, hasLines, isReadable, keyOfRef, lineRows, nameOf, notesOff, pairRows, placeOf, plainText, readQuery, refsIn, sayCut, withNotes } from './model.ts'
import { ChoiceList, LOOK, Path, levelsOf } from './path.tsx'
import { Align, Pop } from './pop.tsx'
import { ReportState, useWatchers } from './reports.ts'
import { type LiveState, type Looks, around, setLive, useLiveState } from './state.ts'
import { type Stream, TimeMode, useStream } from './stream.ts'
import { PopPageButton } from '../popout.tsx'
import { LogsTab, LogsTabs } from './tabs.tsx'
import { NEW_COMMENT, isUnder, useUnsentComments } from './unsentcomments.ts'
import { VirtualList } from './virtual.tsx'
import { Button, IconButton } from '../../button.tsx'
import { PageTools } from '../../pagetools.tsx'

const Menu = { None: '', Older: 'older', Path0: 'path0', Path1: 'path1', Pods: 'pods', Filter: 'filter', Time: 'time', Watch: 'watch', More: 'more' } as const
type Menu = (typeof Menu)[keyof typeof Menu]
const MOST_PICKED = 2000
const VIEW_RETRY_MS = 3000

const LOOKS: readonly [keyof Looks, string][] = [
  ['isWrapped', 'Wrap long lines'],
  ['hasMs', 'Show milliseconds'],
  ['hasColor', 'Color by pod'],
  ['hasEvents', 'Show restarts in the log'],
]

function download(lines: readonly LogLine[], name: string): void {
  const url = URL.createObjectURL(new Blob([`${plainText(lines)}\n`], { type: 'text/plain' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${name.replace(/[^\w.-]+/g, '-')}-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.log`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function Live() {
  const s = useLiveState()
  const [menu, setMenu] = useState<Menu>('')
  const [level, setLevel] = useState<number | null>(null)
  const openIf = (m: Menu) => (o: boolean) => setMenu(was => (o ? m : was === m ? Menu.None : was))
  const [isFollowing, setFollowing] = useState(true)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const lastPick = useRef<string | null>(null)
  const [draft, setDraft] = useState<{ selection: string; at: string; place: string; text: string } | null>(null)
  const [replies, setReplies] = useState<Readonly<Record<string, string | null>>>({})
  const { isUp } = useLive()
  const [watchLines, setWatchLines] = useState<{ selection: string; label: string } | null>(null)
  const [isBusy, setBusy] = useState(false)
  const [asking, setAsking] = useState<ReadonlySet<string> | null>(null)
  const first = s.paths[0] ?? []
  const second = s.isSplit ? (s.paths[1] ?? []) : []
  const keep = useMemo(() => new Set([...picked, ...(draft ? [draft.at] : [])]), [picked, draft?.at])
  const a = useStream(first, s.time, !isFollowing, keep)
  const b = useStream(second, s.time, !isFollowing, keep)
  const env = first[0] ?? 'local'
  const chat = useChat(env)
  const comments = useGotCurrent('GET /v1/logs/comments').data?.comments ?? []
  const watchers = useWatchers().data
  const found = useMemo(() => {
    const out = new Map<string, { id: string; watcher: string; watcherId: string }>()
    for (const r of watchers?.reports ?? []) if (r.state !== ReportState.Replaced) for (const l of r.lines) out.set(l.ref, { id: r.id, watcher: r.watcher, watcherId: r.watcherId })
    return out
  }, [watchers])
  const { query, error } = useMemo(() => readQuery(s.query), [s.query])
  const shape = { query, off: new Set(s.off), open, hasEvents: s.looks.hasEvents }
  const aRows = useMemo(() => lineRows(a.lines, shape), [a.lines, query, s.off, open, s.looks.hasEvents])
  const bRows = useMemo(() => lineRows(b.lines, shape), [b.lines, query, s.off, open, s.looks.hasEvents])
  const pairs = useMemo(() => (s.isSplit ? pairRows(aRows, bRows) : []), [aRows, bRows, s.isSplit])
  const notes = comments.filter(c => c.state !== CommentState.Resolved && c.chatId === env)
  const older = useMemo(() => {
    const off = notesOff([...aRows, ...bRows], notes)
    return notes.filter(c => off.has(c.id))
  }, [aRows, bRows, comments, env])
  const isDraftShown = draft !== null && [...aRows, ...(s.isSplit ? bRows : [])].some(r => refsIn(r).includes(draft.at))
  const targetKey = useMemo(() => (s.target ? keyOfRef([...aRows, ...bRows], s.target) : null), [aRows, bRows, s.target])
  const { hasComment, whileSending } = useUnsentComments(draft?.text, replies)
  const show = (o: Pick<LiveState, 'paths'> & Partial<LiveState>) => {
    const isLeft = hasComment && draft !== null && !o.paths.slice(0, (o.isSplit ?? s.isSplit) ? 2 : 1).some(p => isUnder(draft.place, placeOf(p)))
    if (isLeft) void mayLeave().then(yes => yes && setLive(o))
    else setLive(o)
  }
  const placeKey = `${s.paths.map(placeOf).join('|')}|${s.isSplit}`

  const shownPaths = useRef(s.paths)
  useAdjust(() => {
    const was = shownPaths.current.map(placeOf)
    shownPaths.current = s.paths
    const kept = [first, ...(s.isSplit ? [second] : [])].map(placeOf).filter(p => p && was.includes(p))
    const isKept = (ref: string): boolean => {
      const l = [...a.lines, ...b.lines].find(x => x.ref === ref)
      return l !== undefined && kept.some(p => isUnder(l.place, p))
    }
    setPicked(p => new Set([...p].filter(isKept)))
    setDraft(d => (d && kept.some(p => isUnder(d.place, p)) ? d : null))
    lastPick.current = null
    if (!kept.includes(placeOf(first))) setFollowing(s.target === null)
  }, [placeKey], { isAtStart: true })
  useAdjust(() => {
    if (s.time.mode === TimeMode.Live && s.target === null) setFollowing(true)
  }, [JSON.stringify(s.time)])

  useEffect(() => {
    if (!s.target || targetKey || a.isLoading || a.problem || s.query || s.off.length) return
    const t = setTimeout(() => {
      if (s.time.mode === TimeMode.Live) return setLive({ time: around(s.targetAt) })
      setLive({ target: null })
      say({ isOk: false, message: 'That line is no longer in the logs' })
    }, 300)
    return () => clearTimeout(t)
  }, [s.target, targetKey, a.isLoading, a.problem, s.query, s.off, s.time])

  const panes = [first, ...(s.isSplit ? [second] : [])].filter(isReadable).map(placeOf)
  const viewKey = JSON.stringify({ panes, q: error ? '' : s.query, off: s.off, time: s.time })
  useEffect(() => {
    const on = (['error', 'warn', 'info', 'debug'] as const).filter(l => !s.off.includes(l))
    const body = { panes: panes.map(place => ({ place, query: error ? '' : s.query, levels: s.off.length ? on : null, time: s.time })) }
    if (!isUp) return
    let isGone = false
    let t: ReturnType<typeof setTimeout>
    const send = async () => {
      const r = await request('PUT /v1/logs/chats/{chatId}/view', { chatId: env }, body)
      if (!isGone && r.status >= 400) sendIn(VIEW_RETRY_MS)
    }
    const sendIn = (ms: number) => {
      clearTimeout(t)
      t = setTimeout(() => void send(), ms)
    }
    const onFocus = () => sendIn(0)
    sendIn(250)
    window.addEventListener('focus', onFocus)
    return () => {
      isGone = true
      clearTimeout(t)
      window.removeEventListener('focus', onFocus)
    }
  }, [viewKey, env, isUp])
  useEffect(() => () => void request('PUT /v1/logs/chats/{chatId}/view', { chatId: env }, { panes: [] }), [env])

  const all = s.isSplit ? [...a.lines, ...b.lines] : a.lines
  const rowLines = (s.isSplit ? pairs.flatMap(p => [p.left, p.right]) : aRows).flatMap(r => (r?.kind === RowKind.Line ? [r.line] : []))
  const whole = (refs: ReadonlySet<string>): LogLine[] => all.filter(l => refs.has(l.ref) || (l.head !== null && refs.has(l.head)))
  const pickedLines = picked.size ? whole(picked) : []
  const isPickShown = rowLines.some(l => picked.has(l.ref))

  const pick = (line: LogLine, isRange: boolean) => {
    const from = lastPick.current
    lastPick.current = line.ref
    if (isRange && from && from !== line.ref) {
      const i = rowLines.findIndex(l => l.ref === from)
      const j = rowLines.findIndex(l => l.ref === line.ref)
      if (i >= 0 && j >= 0) {
        setPicked(p => new Set([...p, ...rowLines.slice(Math.min(i, j), Math.max(i, j) + 1).map(l => l.ref)]))
        return
      }
    }
    setPicked(p => (p.has(line.ref) ? new Set([...p].filter(r => r !== line.ref)) : new Set([...p, line.ref])))
  }

  const select = async (): Promise<{ id: string; label: string } | null> => {
    const refs = pickedLines.map(l => l.ref).slice(0, MOST_PICKED)
    if (pickedLines.length > MOST_PICKED) say({ isOk: true, message: `Only the first ${MOST_PICKED.toLocaleString('en-US')} of these ${pickedLines.length.toLocaleString('en-US')} lines are used` })
    setBusy(true)
    const r = await request('POST /v1/logs/selections', {}, { refs })
    setBusy(false)
    if (r.status === 201) return r.body
    say({ isOk: false, message: messageOf(r).message })
    return null
  }
  const tell = async (text: string, isSent: boolean): Promise<boolean> => {
    setLive({ isChatOpen: true })
    if (!(await chat.open())) return false
    chat.type(text, isSent)
    return true
  }
  const onAsk = async () => {
    const asked = picked
    setAsking(asked)
    const sel = await select()
    const isTold = sel !== null && (await tell(`[${sel.label}] `, false))
    setAsking(was => (was === asked ? null : was))
    if (!isTold) return
    setPicked(p => new Set([...p].filter(ref => !asked.has(ref))))
    if (lastPick.current && asked.has(lastPick.current)) lastPick.current = null
  }
  const onComment = async () => {
    const at = pickedLines.at(-1)
    if (!at || (hasComment && draft?.at !== at.ref && !(await mayLeave()))) return
    const sel = await select()
    if (!sel) return
    setFollowing(false)
    setDraft(was => ({ selection: sel.id, at: at.ref, place: at.place, text: was?.at === at.ref ? was.text : '' }))
  }
  const onWatch = async () => {
    const sel = await select()
    if (!sel) return
    setWatchLines({ selection: sel.id, label: sel.label })
    setMenu('watch')
  }
  const onCopy = () => {
    D().clipboard.write(plainText(pickedLines))
    say({ isOk: true, message: `Copied ${pickedLines.length.toLocaleString('en-US')} line${pickedLines.length === 1 ? '' : 's'}` })
  }
  const sendComment = async (text: string): Promise<boolean> => {
    if (!draft) return false
    const at = all.find(l => l.ref === draft.at)
    const home = at ? envOfLine(at) : env
    const r = await request('POST /v1/logs/comments', {}, { chatId: home, selection: draft.selection, text })
    if (r.status !== 201) {
      say({ isOk: false, message: messageOf(r).message })
      return false
    }
    setDraft(was => (was?.selection === draft.selection && was.text.trim() === text ? null : was))
    setPicked(new Set())
    const { typed } = r.body
    if (!typed) return true
    if (home === env) void tell(typed, true)
    else {
      sendTo(home, typed, true)
      say({ isOk: true, message: `Saved. It goes to the ${home} chat when you next open a ${home} service` })
    }
    return true
  }

  const actions: LineActions = {
    query,
    looks: s.looks,
    isPicked: ref => picked.has(ref),
    pick,
    toggle: ref => setOpen(o => (o.has(ref) ? new Set([...o].filter(r => r !== ref)) : new Set([...o, ref]))),
    reportOf: ref => found.get(ref),
    openReport: id => {
      const r = watchers?.reports.find(x => x.id === id)
      if (r) void go({ screen: Screen.Logs, tab: 'watchers', id: r.watcherId })
    },
  }
  const card = (c: Comment, hasQuote = false) => <CommentCard key={c.id} c={c} reply={replies[c.id] ?? null} setReply={text => setReplies(r => ({ ...r, [c.id]: text }))} onSent={text => setReplies(r => (r[c.id]?.trim() === text ? { ...r, [c.id]: null } : r))} whileSending={work => whileSending(c.id, work)} hasQuote={hasQuote} chatState={chat.state} isQueued={c.typed !== null && chat.queued.has(c.typed)} onTyped={t => void tell(t, true)} onRestart={() => void chat.open()} />
  const note = (row: Row | PairRow) => {
    if (row.kind === RowKind.Draft) return <CommentDraft text={draft?.text ?? ''} setText={text => setDraft(d => d && { ...d, text })} onSend={text => whileSending(NEW_COMMENT, () => sendComment(text))} onCancel={() => setDraft(null)} />
    const c = row.kind === RowKind.Note ? comments.find(x => x.id === row.id) : undefined
    return c ? card(c) : null
  }
  const setPath = (i: number) => (path: string[]) => show({ paths: s.paths.map((p, k) => (k === i ? path : p)), target: null, ...(s.time.mode === TimeMode.Previous ? { time: { mode: 'live' } } : {}) })
  const unsplit = (keep: number) => show({ isSplit: false, paths: [s.paths[keep] ?? []] })
  const onFollow = (on: boolean, isAsked = false) => {
    if (on && isDraftShown && !isAsked) return
    setFollowing(on)
    if (on && s.target) setLive({ target: null })
  }

  const watchFrom = isReadable(first) ? `Starts from ${nameOf(first[2] ?? first[1] ?? '')} in ${first[0]}. It can read other services too.` : 'It finds the services to read itself.'
  const filter = <Filter text={s.query} error={error} onText={q => setLive({ query: q })} off={shape.off} onOff={(l: Level) => setLive({ off: s.off.includes(l) ? s.off.filter(x => x !== l) : [...s.off, l] })} lines={() => all} isOpen={menu === Menu.Filter} onOpen={openIf(Menu.Filter)} />
  const time = <Time time={s.time} onTime={t => setLive({ time: t, target: null })} path={first} status={a.status} isOpen={menu === Menu.Time} onOpen={openIf(Menu.Time)} onPick={setPath(0)} />
  const path = (i: 0 | 1, st: Status | null) => (
    <Path
      path={s.paths[i] ?? []}
      status={st}
      onPick={setPath(i)}
      open={menu === `path${i}` ? level : null}
      onOpen={l => {
        setLevel(l)
        setMenu(l === null ? '' : `path${i}`)
      }}
    />
  )
  const beside = second.length ? second : first.slice(0, -1).slice(0, 2)
  const hasRead = all.some(l => l.kind !== RowKind.Event)
  const isEmpty = (rows: Parameters<typeof hasLines>[0], st: Stream) => (hasRead ? !hasLines(rows) : !rows.length) && !st.isLoading && !st.problem
  const listKey = `${s.looks.isWrapped}${s.looks.hasMs}`
  const hasToolbar = pickedLines.length > 0 && !isDraftShown

  return (
    <>
      <header class="log-head">
        <LogsTabs at={LogsTab.Live} />
        {!s.isSplit && path(0, a.status)}
        {!s.isSplit && <Pods path={first} status={a.status} isOpen={menu === Menu.Pods} onOpen={openIf(Menu.Pods)} onPick={p => (setPath(0)(p), setMenu(''))} />}
        {filter}
        {time}
        {!s.isSplit && (
          <IconButton icon={ICON.split} label="Open a second stream beside this one" title="Split" disabled={!isReadable(first)} onClick={() => setLive({ isSplit: true, paths: [first, []] })} />
        )}
        <Pop
          label="Add a watcher"
          width={480}
          align={Align.Right}
          isOpen={menu === Menu.Watch}
          onOpen={o => {
            if (!o) setWatchLines(null)
            openIf(Menu.Watch)(o)
          }}
          button={({ isOpen, toggle }) => (
            <Button kind="quiet" icon={ICON.eye} class="in-tone log-watch" data-tone={Look.Watch} aria-expanded={isOpen} onClick={toggle} aria-label="Add a watcher" title="Add a watcher">
              <span class="wide-only">Add a watcher</span>
            </Button>
          )}
        >
          {() => (
            <WatchForm
              key={watchLines?.selection ?? ''}
              place={isReadable(first) ? placeOf(first) : ''}
              from={watchFrom}
              selection={watchLines?.selection}
              label={watchLines?.label}
              onStarted={id => {
                setMenu('')
                setWatchLines(null)
                void go({ screen: Screen.Logs, tab: 'watchers', id })
              }}
            />
          )}
        </Pop>
        <Pop
          label="More"
          width={230}
          align={Align.Right}
          isOpen={menu === Menu.More}
          onOpen={openIf(Menu.More)}
          button={({ isOpen, toggle }) => (
            <IconButton icon={ICON.more} label="More" aria-expanded={isOpen} onClick={toggle} />
          )}
        >
          {() => (
            <>
              {LOOKS.map(([key, name]) => (
                <button type="button" key={key} class="menu-opt" role="menuitemcheckbox" aria-checked={s.looks[key]} onClick={() => setLive({ looks: { ...s.looks, [key]: !s.looks[key] } })}>
                  {name}
                </button>
              ))}
              <div class="rule" />
              <button
                type="button"
                class="menu-opt"
                disabled={!rowLines.length}
                onClick={() => {
                  download(whole(new Set(rowLines.map(l => l.ref))), panes.map(p => p.replace(/\//g, '-')).join('-and-'))
                  setMenu('')
                }}
              >
                Download these lines
              </button>
            </>
          )}
        </Pop>
      </header>
      <PageTools>
        <span class="grow" />
        <PopPageButton page="logs" />
      </PageTools>
      <div class="log-body">
        {s.isSplit && (
          <div class="log-splithead">
            {([0, 1] as const).map(i => {
              const st = i ? b : a
              return (
                <div key={i} class="log-cellhead">
                  {path(i, st.status)}
                  {st.status && (
                    <span class="ellipsis small in-tone" data-tone={st.status.tone === Tone.Ok ? Look.Quiet : LOOK[st.status.tone]}>
                      {st.status.say}
                    </span>
                  )}
                  <span class="grow" />
                  <CloseButton label={`Close the ${i ? 'right' : 'left'} stream`} onClick={() => unsplit(i ? 0 : 1)} />
                </div>
              )
            })}
          </div>
        )}
        <Problem stream={a} name={s.isSplit ? nameOf(first[2] ?? first[1] ?? '') : ''} />
        {s.isSplit && <Problem stream={b} name={nameOf(second[2] ?? second[1] ?? '')} />}
        <Cut stream={a} name={s.isSplit ? nameOf(first[2] ?? first[1] ?? '') : ''} />
        {s.isSplit && <Cut stream={b} name={nameOf(second[2] ?? second[1] ?? '')} />}
        <section class="log-lines" aria-label={s.isSplit ? 'Two streams on one clock' : 'Log lines'}>
          {!isReadable(first) ? (
            <Start onPick={setPath(0)} path={first} />
          ) : s.isSplit && !isReadable(second) ? (
            <div class="log-choose">
              <div class="log-half">
                <VirtualList<Row> rows={withNotes(aRows, refsIn, notes, draft?.at ?? null) as Row[]} estimate={r => (r.kind === RowKind.Note || r.kind === RowKind.Draft ? 90 : 20)} label="Left stream" isFollowing={isFollowing} onFollow={onFollow} layoutKey={listKey}>
                  {r => (r.kind === RowKind.Line || r.kind === RowKind.Event ? <LogRow row={r as LineRow | EventRow} a={actions} isHalf /> : note(r))}
                </VirtualList>
              </div>
              <div class="log-second">
                <h2 class="pane-title">Choose the second stream</h2>
                <ChoiceList key={placeOf(second)} parent={beside} title={nextOf(beside)} pick={p => setPath(1)(p)} />
                <button type="button" class="quiet-link link small" onClick={() => setPath(1)(second.length > 1 ? second.slice(0, -1) : [])}>
                  Look somewhere else
                </button>
              </div>
            </div>
          ) : s.isSplit ? (
            <VirtualList<PairRow>
              rows={withNotes(pairs, p => [...refsIn(p.left), ...refsIn(p.right)], notes, draft?.at ?? null) as PairRow[]}
              estimate={r => (r.kind === RowKind.Pair ? 20 : 90)}
              label="Both streams by time"
              isFollowing={isFollowing}
              onFollow={onFollow}
              layoutKey={listKey}
              target={targetKey}
              onTarget={() => setLive({ target: null })}
              foot={hasToolbar ? 56 : 0}
            >
              {r => (r.kind === RowKind.Pair ? <Pair row={r} a={actions} /> : note(r))}
            </VirtualList>
          ) : (
            <VirtualList<Row>
              rows={withNotes(aRows, refsIn, notes, draft?.at ?? null) as Row[]}
              estimate={r => (r.kind === RowKind.Note || r.kind === RowKind.Draft ? 90 : 20)}
              label="Live log"
              isFollowing={isFollowing}
              onFollow={onFollow}
              layoutKey={listKey}
              target={targetKey}
              onTarget={() => setLive({ target: null })}
              foot={hasToolbar ? 56 : 0}
              head={s.time.mode === TimeMode.Live && a.lines.length > 0 ? <Earlier stream={a} /> : undefined}
            >
              {r => (r.kind === RowKind.Line || r.kind === RowKind.Event ? <LogRow row={r as LineRow | EventRow} a={actions} /> : note(r))}
            </VirtualList>
          )}
          {isReadable(first) && (!s.isSplit || isReadable(second)) && (s.isSplit ? isEmpty(pairs, a) && !b.isLoading : isEmpty(aRows, a)) && (
            <div class="log-none">
              <Empty>{hasRead ? (s.query.trim() ? `No line matches “${s.query.trim()}”.` : 'No line has a level you picked.') : s.time.mode === TimeMode.Live ? 'No lines yet. New ones show here as they come.' : 'No lines in this time.'}</Empty>
            </div>
          )}
          {older.length > 0 && !a.isLoading && (
            <div class="log-older">
              <Pop
                label="Comments on lines that aren’t shown"
                width={560}
                align={Align.Right}
                isOpen={menu === Menu.Older}
                onOpen={openIf(Menu.Older)}
                button={({ isOpen, toggle }) => (
                  <Button icon={ICON.note} class="log-float" aria-expanded={isOpen} onClick={toggle}>
                    {older.length} comment{older.length === 1 ? '' : 's'} on other lines
                  </Button>
                )}
              >
                {() => older.map(c => card(c, true))}
              </Pop>
            </div>
          )}
          {(a.isLoading || b.isLoading) && !all.length && (
            <div class="log-none">
              <Empty>Reading the logs…</Empty>
            </div>
          )}
          {!isFollowing && s.time.mode === TimeMode.Live && isReadable(first) && !hasToolbar && (
            <Button icon={ICON.stepDown} class="log-float log-follow" onClick={() => onFollow(true, true)}>
              Follow new lines
            </Button>
          )}
          {hasToolbar && <Toolbar n={pickedLines.length} busy={isBusy || asking === picked} onAsk={() => void onAsk()} onComment={() => void onComment()} canWatch={isPickShown} onWatch={() => void onWatch()} onCopy={onCopy} onClear={() => {
                setPicked(new Set())
                lastPick.current = null
              }} />}
        </section>
        {first.length > 0 && <LogsChat chat={chat} isOpen={s.isChatOpen} onToggle={() => setLive({ isChatOpen: !s.isChatOpen })} />}
      </div>
    </>
  )
}

const nextOf = (path: readonly string[]): string => levelsOf(path, true).at(-1)?.title ?? 'Service'

function Earlier({ stream }: { stream: Stream }) {
  if (stream.hasAll) return <span class="sub small">The logs start here</span>
  return (
    <Button kind="quiet" size="small" disabled={stream.isEarlier} onClick={() => void stream.loadEarlier()}>
      {stream.isEarlier ? 'Reading older lines…' : 'Show older lines'}
    </Button>
  )
}

function Cut({ stream, name }: { stream: Stream; name: string }) {
  if (!stream.isCut) return null
  return (
    <Banner tone={Look.Warn} isFlat>
      {name ? `${name}: ` : ''}
      {sayCut(stream.isCut)}
    </Banner>
  )
}

function Start({ onPick, path }: { onPick: (path: string[]) => void; path: string[] }) {
  return (
    <div class="log-start">
      <div class="log-second">
        <h2 class="pane-title">{path.length ? `In ${path.map(nameOf).join(' / ')}` : 'Where are the logs?'}</h2>
        <ChoiceList key={placeOf(path)} parent={path} title={nextOf(path)} pick={onPick} />
        {path.length > 0 && (
          <button type="button" class="quiet-link link small" onClick={() => onPick(path.slice(0, -1))}>
            Back
          </button>
        )}
      </div>
    </div>
  )
}
