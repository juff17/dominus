import { Fragment, createContext } from 'preact'
import { useContext, useEffect, useState } from 'preact/hooks'
import { type Agent, Dialog, Screen, go, openDialog, useLive, useSetting } from '../../api.ts'
import { actOn, send } from '../../endpoints.ts'
import { SplitPanes, WholeRows } from '../../split.tsx'
import { Fold } from '../../split-model.ts'
import { Ago, Banner, Dot, Ink, Light, Pill, Row } from '../../parts.tsx'
import { Tone } from '../../states.ts'
import { Chevron, ICON } from '../../icons.tsx'
import { Empty } from '../../ui.tsx'
import { couldntRead } from '../../read-names.ts'
import { ReadError } from '../../readerror.tsx'
import { stopAgent } from '../../stopagent.ts'
import { watcherChat } from './chat.tsx'
import { QuotedLine } from './lines.tsx'
import { WatchForm } from './menus.tsx'
import { clock, moment, nameOf, pathOf } from './model.ts'
import { type Card, Mood, type Report, ReportKind, ReportState, type Watcher, WatcherState, cardsOf, changedAt, handoff, headline, placeName, useWatchers } from './reports.ts'
import { openLogs } from './state.ts'
import { PopPageButton } from '../popout.tsx'
import { LogsTab, LogsTabs } from './tabs.tsx'
import { Button, IconButton } from '../../button.tsx'
import { PageTools } from '../../pagetools.tsx'

export const MOOD: Record<Mood, Tone> = { needs: Tone.Warn, know: Tone.Note, busy: Tone.Info, calm: Tone.Watch, off: Tone.Quiet, failed: Tone.Danger }
const KIND: Record<ReportKind, Tone> = { needs_you: MOOD.needs, worth_knowing: MOOD.know, all_fine: MOOD.off }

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

const head = (
  <>
    <header class="log-head">
      <LogsTabs at={LogsTab.Watchers} />
    </header>
    <PageTools>
      <span class="grow" />
      <PopPageButton page="logs" />
    </PageTools>
  </>
)

export function Watchers({ at }: { at: string }) {
  const { data, error } = useWatchers()
  const { snapshot } = useLive()
  const [isNew, setNew] = useState(0)
  if (!data)
    return (
      <>
        {head}
        {error ? (
          <ReadError what="the watchers" why={error} />
        ) : (
          <Empty>Reading the watchers…</Empty>
        )}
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
      {head}
      <Known.Provider value={new Set(data.watchers.map(w => w.id))}>
      <div class="log-watchers">
        <nav class="log-side" aria-label="Watchers">
          <Row isLine isMenu isOn={!one} onClick={() => open('')}>
            <span class="grow">Overview</span>
            {needs.length > 0 && <Pill tone={Tone.Warn}>{needs.length}</Pill>}
          </Row>
          <div class="log-sidehead">
            <h2 class="side-label">Watching</h2>
            {running.length > 0 && (
              <Pill>
                {running.length} of {data.limit}
              </Pill>
            )}
            <IconButton icon={ICON.plus} isSmall label="Add a watcher" onClick={() => {
                open('')
                setNew(n => n + 1)
              }} />
          </div>
          {running.map(w => (
            <Item key={w.id} w={w} reports={data.reports} agent={agentOf(w)} isOn={w.id === one?.id} />
          ))}
          {!running.length && <Empty isSmall>None running.</Empty>}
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
      <button type="button" class="link log-sidehead" aria-expanded={isShown} onClick={() => setOpen(!isShown)}>
        <Chevron isShut={!isShown} size={12} />
        <span class="side-label">Ended</span>
        <Pill>{list.length}</Pill>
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
  const at = newest ? changedAt(newest) : w.startedAt
  return (
    <div class={`x-row${canStop ? ' has-x' : ''}`}>
      <Row isMenu class="log-item" isOn={isOn} onClick={() => open(w.id)} title={`${w.name}: ${last}`}>
        <Dot size={8} tone={w.problems.length ? Tone.Danger : MOOD[w.mood]} />
        <span class="log-itemtext">
          <b class="ellipsis">{w.name}</b>
          <span class={`ellipsis small in-tone${isBusy && !w.problems.length ? ' shimmer' : ''}`} data-tone={w.problems.length ? Tone.Danger : w.mood === Mood.Needs ? Tone.Warn : Tone.Quiet}>
            {last}
            {isBusy && !w.problems.length && <Light words={last} />}
          </span>
        </span>
        <span class="age" title={moment(at)}>
          <Ago at={at} />
        </span>
      </Row>
      {canStop && (
        <IconButton icon={ICON.stop} isSmall isStop class="row-x" label={`Stop ${w.name}`} title="Stop agent" onClick={() => void stopAgent(agent, askFirst)} />
      )}
    </div>
  )
}

function Lines({ r }: { r: Report }) {
  if (!r.lines.length) return null
  return (
    <div class="quote log-quote">
      {r.lines.map(l => (
        <QuotedLine key={l.ref} line={l} at={clock(l.at)} />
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
          <span class="log-at">{moment(u.at)}</span>
          <span>{u.text}</span>
        </li>
      ))}
      {left > 0 && !isAll && (
        <li>
          <button type="button" class="link more-btn" onClick={() => setAll(true)}>
            Show {left} more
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
      {place.length > 1 && (
        <Button kind="quiet" onClick={() => openLogs(place, line)}>
          Open in Logs
        </Button>
      )}
      {!isOwn && isKnown(r.watcherId) && (
        <Button kind="quiet" onClick={() => reply(r.watcherId)}>
          Reply
        </Button>
      )}
      {r.state === ReportState.Open && (
        <Button kind="quiet" onClick={() => void actOn('PATCH /v1/reports/{reportId}', { reportId: r.id }, { state: 'done' })}>
          Done
        </Button>
      )}
      {r.kind === ReportKind.NeedsYou && r.state === ReportState.Open && (
        <Button kind="main" onClick={() => openDialog(Dialog.NewAgent, { prompt: handoff(r, others) })}>
          Start an agent on it
        </Button>
      )}
    </div>
  )
}

const seen = (r: Report) => {
  if (!r.isSeen) void send('PATCH /v1/reports/{reportId}', { reportId: r.id }, { isSeen: true })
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
            <article key={r.id} class="card log-card" data-tone={Tone.Warn} aria-label={r.title}>
              <h2 class="pane-title">{r.title}</h2>
              <p>{r.why}</p>
              {others.map(o => (
                <p key={o.id}>
                  <b>{o.watcher}:</b> {o.title}. {o.why}
                </p>
              ))}
              <Updates r={r} />
              {r.next && <p class="log-next">{r.next}</p>}
              <Lines r={r} />
              <div class="log-cardfoot">
                <Actions r={r} others={others} isOwn={false} />
                <span class="from">
                  {[...new Map([r, ...others].map(x => [x.watcherId, x.watcher]))].map(([id, name]) =>
                    list.some(w => w.id === id) ? (
                      <button type="button" key={id} class="text-link" onClick={() => open(id)}>
                        {name}
                      </button>
                    ) : (
                      <span key={id}>{name}</span>
                    ),
                  )}
                  <span title={r.updates.length ? `${moment(r.at)}, updated ${moment(changedAt(r))}` : moment(r.at)}>
                    <Ago at={r.at} /> ago
                    {r.updates.length > 0 && (
                      <>
                        , updated <Ago at={changedAt(r)} /> ago
                      </>
                    )}
                  </span>
                </span>
              </div>
            </article>
          ))}
          {know.length > 0 && <h2 class="sect log-section">Worth knowing</h2>}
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
        <Dot size={8} tone={KIND[r.kind]} />
        <span class="log-reporttext">
          <span class={`title${r.isSeen ? '' : ' new'}`}>{r.title}</span>
          <span class="why">{r.why}</span>
          {others.map(o => (
            <span key={o.id} class="why">
              <b>{o.watcher}:</b> {o.title}. {o.why}
            </span>
          ))}
        </span>
        <span class="log-when">
          <span class="age" title={moment(changedAt(r))}>
            <Ago at={changedAt(r)} />
          </span>
          {r.state === ReportState.Open && r.updates.length > 0 && <span>{r.updates.length === 1 ? '1 update' : `${r.updates.length} updates`}</span>}
          {!isOwn && <span class="ellipsis">{r.watcher}</span>}
          {r.state !== ReportState.Open && <span>{r.state === ReportState.Done ? 'done' : 'updated'}</span>}
        </span>
      </button>
      {isOn && (
        <div class="log-reportbody">
          <Updates r={r} />
          {r.next && <p class="log-next">{r.next}</p>}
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
  }, [isOn, shown && changedAt(shown)])
  const setFold = (f: Fold) => {
    localStorage.setItem(CHAT_KEY, f === Fold.Bottom ? 'shut' : 'open')
    setFoldState(f)
  }
  const told = {
    name: 'Reports',
    count: list.length,
    last: list[0]?.title ?? 'No reports yet.',
    body: (
      <div class="log-topbody">
        <WholeRows>
          {list.map(r => (
            <ReportRow key={r.id} r={r} isOn={isOn === r.id} isOwn onToggle={() => setOn(isOn === r.id ? '' : r.id)} />
          ))}
          {!list.length && <Empty>No reports yet.</Empty>}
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
          <h1 class="pane-title ellipsis" title={w.name}>
            {w.name}
          </h1>
          <span class="ellipsis sub small">
            {places} · <Ink class={w.mood === Mood.Busy ? 'shimmer' : undefined} tone={MOOD[w.mood]}>{w.say}{w.mood === Mood.Busy && <Light words={w.say} />}</Ink> · {w.endedAt ? `ended ${moment(w.endedAt)}` : `since ${moment(w.startedAt)}`}
          </span>
        </span>
        <Button icon={ICON.panel} aria-expanded={isDetails} onClick={() => setDetails(d => !d)}>
          Details
        </Button>
        {canStop && (
          <Button kind="danger" icon={ICON.stop} onClick={() => void stopAgent(agent, askFirst)}>
            Stop agent
          </Button>
        )}
      </header>
      {w.problems.map(p => (
        <Banner key={p.place} tone={Tone.Danger} isFlat role="alert">
          {couldntRead(placeName(p.place), p.problem)}. Trying again.
        </Banner>
      ))}
      <div class="log-onebody">
        <SplitPanes id="watcher" top={told} bottom={watcherChat(agent, w.state === WatcherState.Running ? w.say : undefined)} fold={fold} onFold={setFold} />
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
    <aside class="inspector log-details" aria-label="Details">
      <dl class="facts">
        {rows.map(([k, list]) => (
          <Fragment key={k}>
            <dt class="sub">{k}</dt>
            <dd>
              {list.map(v => (
                <div key={v}>{v}</div>
              ))}
            </dd>
          </Fragment>
        ))}
      </dl>
    </aside>
  )
}
