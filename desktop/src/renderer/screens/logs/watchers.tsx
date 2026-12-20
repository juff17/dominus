import { createContext } from 'preact'
import { useContext, useEffect, useState } from 'preact/hooks'
import { type Agent, Dialog, Screen, act, call, go, openDialog, useLive, useSetting } from '../../api.ts'
import { SplitPanes, WholeRows } from '../../split.tsx'
import { Fold } from '../../split-model.ts'
import { Empty, ICON, Icon } from '../../ui.tsx'
import { stopAgent } from '../session.tsx'
import { watcherChat } from './chat.tsx'
import { WatchForm } from './menus.tsx'
import { clock, moment, nameOf, pathOf } from './model.ts'
import { type Card, Mood, type Report, ReportKind, ReportState, type Watcher, WatcherState, cardsOf, changedAt, handoff, headline, placeName, useWatchers } from './reports.ts'
import { setLive, showLine } from './state.ts'
import { PopPageButton } from '../popout.tsx'
import { LogsTab, Tabs } from './tabs.tsx'

export const MOOD: Record<Mood, string> = { needs: 'var(--warn)', know: 'var(--info)', busy: 'var(--accent)', calm: 'var(--ok)', off: 'var(--faint)', failed: 'var(--danger)' }
const KIND = { needs_you: 'var(--warn)', worth_knowing: 'var(--info)', all_fine: 'var(--faint)' } as const
const INK = { error: 'var(--danger-soft)', warn: 'var(--warn-soft)', info: 'var(--fg)', debug: 'var(--dim)' } as const

export const watcherAgent = (agents: readonly Agent[], w: Watcher): Agent | undefined => agents.find(a => a.id === w.agentId || (w.jobId && a.jobId === w.jobId))
const open = (id: string) => void go({ screen: Screen.Logs, tab: 'watchers', id: id || undefined })
const Known = createContext<ReadonlySet<string>>(new Set())
const useKnown = (): ((id: string) => boolean) => {
  const known = useContext(Known)
  return id => known.has(id)
}
const reply = (id: string) => {
  localStorage.setItem(CHAT_KEY, 'open')
  open(id)
}

export function Watchers({ at }: { at: string }) {
  const { data, error } = useWatchers()
  const { snapshot } = useLive()
  const [isNew, setNew] = useState(0)
  if (!data)
    return (
      <>
        <header class="log-head">
          <Tabs at={LogsTab.Watchers} />
        <span class="grow" />
        <PopPageButton page="logs" />
        </header>
        <Empty>{error ?? 'Reading the watchers…'}</Empty>
      </>
    )
  const one = data.watchers.find(w => w.id === at)
  const agentOf = (w: Watcher) => watcherAgent(snapshot?.agents ?? [], w)
  const cards = cardsOf(data.reports)
  const needs = cards.filter(c => c.first.kind === ReportKind.NeedsYou)
  const running = data.watchers.filter(w => w.state === WatcherState.Running).sort((a, b) => b.startedAt - a.startedAt)
  const ended = data.watchers.filter(w => w.state !== WatcherState.Running).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  return (
    <>
      <header class="log-head">
        <Tabs at={LogsTab.Watchers} />
        <span class="grow" />
        <PopPageButton page="logs" />
      </header>
      <Known.Provider value={new Set(data.watchers.map(w => w.id))}>
      <div class="log-watchers">
        <nav class="log-side" aria-label="Watchers">
          <button type="button" class="log-over" aria-current={one ? undefined : 'page'} onClick={() => open('')}>
            <span class="grow">Overview</span>
            {needs.length > 0 && <span class="log-count">{needs.length}</span>}
          </button>
          <div class="log-sidehead">
            <span class="grow">
              Watching <span class="muted">{running.length ? `${running.length} of ${data.limit}` : ''}</span>
            </span>
            <button
              type="button"
              class="icon-btn"
              aria-label="New watcher"
              title="New watcher"
              onClick={() => {
                open('')
                setNew(n => n + 1)
              }}
            >
              <Icon d={ICON.plus} size={13} width={2.2} />
            </button>
          </div>
          {running.map(w => (
            <Item key={w.id} w={w} reports={data.reports} agent={agentOf(w)} isOn={w.id === one?.id} />
          ))}
          {!running.length && <span class="log-hint">None running.</span>}
          {ended.length > 0 && <Ended list={ended} reports={data.reports} on={one?.id} />}
        </nav>
        {one ? <One key={one.id} w={one} agent={agentOf(one)} reports={data.reports.filter(r => r.watcherId === one.id)} /> : <Overview cards={cards} list={data.watchers} focus={isNew} running={running.length} />}
      </div>
      </Known.Provider>
    </>
  )
}

function Ended({ list, reports, on }: { list: Watcher[]; reports: Report[]; on?: string }) {
  const [isOpen, setOpen] = useState<boolean | null>(null)
  const isShown = isOpen ?? list.some(w => w.id === on)
  return (
    <>
      <button type="button" class="log-sidehead link" aria-expanded={isShown} onClick={() => setOpen(!isShown)}>
        <span class="grow">Ended</span>
        <span class="muted">{list.length}</span>
        <Icon d={isShown ? ICON.down : 'M9 6l6 6-6 6'} size={10} width={2.6} />
      </button>
      {isShown && list.map(w => <Item key={w.id} w={w} reports={reports} agent={undefined} isOn={w.id === on} />)}
    </>
  )
}

function Item({ w, reports, agent, isOn }: { w: Watcher; reports: readonly Report[]; agent: Agent | undefined; isOn: boolean }) {
  const askFirst = useSetting('hub.askStopAgent') !== false
  const newest = reports.find(r => r.id === w.newest)
  const isBusy = w.mood === Mood.Busy && w.doing !== ''
  const last = w.problems[0] ? `Can’t read ${placeName(w.problems[0].place)}` : isBusy || !newest ? w.say : newest.title
  const canStop = w.state === WatcherState.Running && agent && !agent.isStopped
  return (
    <div class={`log-item${canStop ? ' has-x' : ''}`}>
      <button type="button" aria-current={isOn ? 'page' : undefined} onClick={() => open(w.id)} title={`${w.name}: ${last}`}>
        <span class="dot8" style={{ background: w.problems.length ? 'var(--danger)' : MOOD[w.mood] }} />
        <span class="log-itemtext">
          <span class="ellipsis name">{w.name}</span>
          <span class="ellipsis last" style={{ color: w.problems.length ? 'var(--danger)' : w.mood === Mood.Needs ? 'var(--warn-soft)' : undefined }}>
            {last}
          </span>
        </span>
        <span class="age">{moment(newest ? changedAt(newest) : w.startedAt)}</span>
      </button>
      {canStop && (
        <button type="button" class="icon-btn x" aria-label={`Stop ${w.name}`} title="Stop" onClick={() => void stopAgent(agent, askFirst)}>
          <Icon d={ICON.close} size={13} width={2} />
        </button>
      )}
    </div>
  )
}

function Lines({ r }: { r: Report }) {
  if (!r.lines.length) return null
  return (
    <div class="log-quote mono">
      {r.lines.map(l => (
        <div key={l.ref} title={l.text}>
          <span class="at">{clock(l.at)}</span> <span class="pod">{l.short}</span> <span style={{ color: INK[l.level] }}>{l.text}</span>
        </div>
      ))}
    </div>
  )
}

const UPDATES_SHOWN = 3

function Updates({ r }: { r: Report }) {
  const [isAll, setAll] = useState(false)
  if (!r.updates.length) return null
  const list = [...r.updates].reverse()
  const left = list.length - UPDATES_SHOWN
  return (
    <ol class="log-updates" aria-label="Updates">
      {(isAll ? list : list.slice(0, UPDATES_SHOWN)).map(u => (
        <li key={`${u.at} ${u.text}`}>
          <span class="at">{moment(u.at)}</span>
          <span>{u.text}</span>
        </li>
      ))}
      {left > 0 && !isAll && (
        <li>
          <button type="button" class="quiet-link link" onClick={() => setAll(true)}>
            Show {left} earlier
          </button>
        </li>
      )}
    </ol>
  )
}

function Actions({ r, others, isOwn }: { r: Report; others: readonly Report[]; isOwn: boolean }) {
  const isKnown = useKnown()
  const line = r.lines.at(-1)
  const place = line ? pathOf(line.place).slice(0, 3) : pathOf(r.services[0] ?? '').slice(0, 3)
  return (
    <div class="log-acts">
      {r.kind === ReportKind.NeedsYou && r.state === ReportState.Open && (
        <button type="button" class="b b-fill b-big" onClick={() => openDialog(Dialog.NewAgent, { prompt: handoff(r, others) })}>
          Start an agent on it
        </button>
      )}
      {place.length > 1 && (
        <button
          type="button"
          class="log-act"
          onClick={() => {
            if (line) showLine(line, place)
            else setLive({ paths: [place], isSplit: false, query: '', off: [], time: { mode: 'live' }, target: null })
            void go({ screen: Screen.Logs, tab: 'live' })
          }}
        >
          Open in Logs
        </button>
      )}
      {!isOwn && isKnown(r.watcherId) && (
        <button type="button" class="log-act" onClick={() => reply(r.watcherId)}>
          Reply
        </button>
      )}
      {r.state === ReportState.Open && (
        <button type="button" class="log-act" onClick={() => void act('PATCH', `/v1/reports/${r.id}`, { state: 'done' })}>
          Done
        </button>
      )}
    </div>
  )
}

const seen = (r: Report) => {
  if (!r.isSeen) void call('PATCH', `/v1/reports/${r.id}`, { isSeen: true })
}

function Overview({ cards, list, focus, running }: { cards: Card[]; list: Watcher[]; focus: number; running: number }) {
  const needs = cards.filter(c => c.first.kind === ReportKind.NeedsYou)
  const know = cards.filter(c => c.first.kind === ReportKind.WorthKnowing)
  const [isOn, setOn] = useState('')
  return (
    <section class="log-home" aria-label="Overview">
      <div class="log-scroll">
        <div class="log-column">
          <h1>{list.length ? headline(needs.length) : 'Watchers read logs while you do something else'}</h1>
          {!list.length && <p class="log-lead">Say what to look for in your own words. A watcher works out which logs to read, waits without using tokens, and reports here when it finds something. It can’t change anything.</p>}
          {list.length > 0 && !cards.length && <p class="log-lead">{running ? `${running} ${running === 1 ? 'watcher is' : 'watchers are'} reading. What they find shows here.` : 'Nothing is watching right now.'}</p>}
          {needs.map(({ first: r, others }) => (
            <article key={r.id} class="log-card" aria-label={r.title}>
              <h2>{r.title}</h2>
              <p>{r.why}</p>
              {others.map(o => (
                <p key={o.id} class="also">
                  <b>{o.watcher}:</b> {o.title}. {o.why}
                </p>
              ))}
              <Updates r={r} />
              {r.next && <p class="next">{r.next}</p>}
              <Lines r={r} />
              <div class="log-cardfoot">
                <Actions r={r} others={others} isOwn={false} />
                <span class="from">
                  {[...new Map([r, ...others].map(x => [x.watcherId, x.watcher]))].map(([id, name]) =>
                    list.some(w => w.id === id) ? (
                      <button type="button" key={id} class="quiet-link link" onClick={() => open(id)}>
                        {name}
                      </button>
                    ) : (
                      <span key={id}>{name}</span>
                    ),
                  )}
                  <span>{r.updates.length ? `${moment(r.at)}, updated ${moment(changedAt(r))}` : moment(r.at)}</span>
                </span>
              </div>
            </article>
          ))}
          {know.length > 0 && <h2 class="log-section">Worth knowing</h2>}
          {know.map(({ first: r, others }) => (
            <ReportRow key={r.id} r={r} others={others} isOn={isOn === r.id} isOwn={false} onToggle={() => setOn(isOn === r.id ? '' : r.id)} />
          ))}
        </div>
      </div>
      <div class="log-homefoot">
        <div class="log-column">
          <WatchForm focus={focus} isBig place="" from="It finds the services to read itself. Name one to start there." onStarted={open} />
        </div>
      </div>
    </section>
  )
}

function ReportRow({ r, others = [], isOn, isOwn, onToggle }: { r: Report; others?: readonly Report[]; isOn: boolean; isOwn: boolean; onToggle: () => void }) {
  return (
    <article data-row class={`log-report${isOn ? ' on' : ''}${isOwn ? ' own' : ''}${r.state === ReportState.Open ? '' : ' past'}`} aria-label={r.title}>
      <button
        type="button"
        class="log-reporthead"
        aria-expanded={isOn}
        onClick={() => {
          if (!isOn) seen(r)
          onToggle()
        }}
      >
        <span class="dot8" style={{ background: KIND[r.kind] }} />
        <span class="log-reporttext">
          <span class={`title${r.isSeen ? '' : ' new'}`}>{r.title}</span>
          <span class="why">{r.why}</span>
          {others.map(o => (
            <span key={o.id} class="why">
              <b>{o.watcher}:</b> {o.title}. {o.why}
            </span>
          ))}
        </span>
        <span class="when">
          {moment(changedAt(r))}
          {r.state === ReportState.Open && r.updates.length > 0 && <span>{r.updates.length === 1 ? '1 update' : `${r.updates.length} updates`}</span>}
          {!isOwn && <span class="ellipsis">{r.watcher}</span>}
          {r.state !== ReportState.Open && <span>{r.state === ReportState.Done ? 'done' : 'updated'}</span>}
        </span>
      </button>
      {isOn && (
        <div class="log-reportbody">
          <Updates r={r} />
          {r.next && <p class="next">{r.next}</p>}
          <Lines r={r} />
          <Actions r={r} others={others} isOwn={isOwn} />
        </div>
      )}
    </article>
  )
}

const CHAT_KEY = 'dominus.logs.watcherChat'

export function One({ w, agent, reports }: { w: Watcher; agent: Agent | undefined; reports: Report[] }) {
  const askFirst = useSetting('hub.askStopAgent') !== false
  const list = [...reports].sort((a, b) => changedAt(b) - changedAt(a))
  const [isOn, setOn] = useState(() => list.find(r => r.state === ReportState.Open)?.id ?? '')
  const [isDetails, setDetails] = useState(false)
  const [fold, setFoldState] = useState<Fold>(() => (localStorage.getItem(CHAT_KEY) === 'shut' ? Fold.Bottom : Fold.None))
  const shown = list.find(r => r.id === isOn)
  useEffect(() => {
    if (shown) seen(shown)
  }, [isOn, shown?.updates.length])
  const setFold = (f: Fold) => {
    localStorage.setItem(CHAT_KEY, f === Fold.Bottom ? 'shut' : 'open')
    setFoldState(f)
  }
  const told = {
    name: 'Reports',
    sub: list.length || '',
    last: list[0]?.title ?? 'No reports yet.',
    body: (
      <div class="log-topbody">
        <WholeRows>
          {list.map(r => (
            <ReportRow key={r.id} r={r} isOn={isOn === r.id} isOwn onToggle={() => setOn(isOn === r.id ? '' : r.id)} />
          ))}
          {!list.length && <p class="log-lead pad">No reports yet.</p>}
        </WholeRows>
        {isDetails && <Details w={w} />}
      </div>
    ),
  }
  const places = w.reads.length ? [...new Set(w.reads.map(p => nameOf(pathOf(p)[0] ?? '')))].join(', ') : 'finding what to read'
  const canStop = w.state === WatcherState.Running && agent && !agent.isStopped
  return (
    <section class="log-one" aria-label={w.name}>
      <header>
        <span class="log-onetitle">
          <h1 class="ellipsis" title={w.name}>
            {w.name}
          </h1>
          <span class="ellipsis sub small">
            {places} · <span style={{ color: MOOD[w.mood] }}>{w.say}</span> · {w.endedAt ? `ended ${moment(w.endedAt)}` : `since ${moment(w.startedAt)}`}
          </span>
        </span>
        {canStop && (
          <button type="button" class="b b-danger" onClick={() => void stopAgent(agent, askFirst)}>
            <Icon d={ICON.stop} size={16} width={2.4} />
            Stop agent
          </button>
        )}
        <button type="button" class="b b-line" aria-expanded={isDetails} onClick={() => setDetails(d => !d)}>
          <Icon d={ICON.panel} size={14} width={2} />
          Details
        </button>
      </header>
      {w.problems.map(p => (
        <div key={p.place} class="log-said bad" role="alert">
          {placeName(p.place)}: {p.problem}. Trying again.
        </div>
      ))}
      <div class="log-onebody">
        <SplitPanes id="watcher" top={told} bottom={watcherChat(agent)} fold={fold} onFold={setFold} />
      </div>
    </section>
  )
}

function Details({ w }: { w: Watcher }) {
  const rows: [string, string[]][] = [
    ['You asked', [w.prompt]],
    ['Reads', w.reads.length ? w.reads.map(placeName) : ['Nothing yet: it is working out where to look']],
    ['Wakes up for', w.wakeSays],
    ['Stays quiet about', [w.quietAbout || 'Nothing it has said']],
    ['Runs until', [w.endedAt ? `It ended ${moment(w.endedAt)}` : w.until ? moment(w.until) : 'you stop it']],
  ]
  return (
    <aside class="log-details" aria-label="Details">
      <dl>
        {rows.map(([k, list]) => (
          <div key={k}>
            <dt>{k}</dt>
            {list.map(v => (
              <dd key={v}>{v}</dd>
            ))}
          </div>
        ))}
      </dl>
    </aside>
  )
}
