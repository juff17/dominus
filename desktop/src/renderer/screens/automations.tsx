import { useState } from 'preact/hooks'
import { Screen, go, pin, useApi, useNav } from '../api.ts'
import { Pill } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Empty } from '../ui.tsx'
import { Mark } from './automation-art.tsx'
import { App, type AppView, type Topic, type View, isForge, newer, onCount, rowsOf, summaryOf } from './automation-model.ts'
import { Panel } from './automation-panel.tsx'
import { PageTools } from '../pagetools.tsx'

const topicsOf = (app: AppView): Topic[] => app.groups.flatMap(g => g.topics)

export function Automations() {
  const { route } = useNav()
  const { data: read, error, reload } = useApi<View>('/v1/automations')
  const [put, setPut] = useState<View | null>(null)
  if (!read) return error ? <ReadError what="the rules" why={error} /> : <Empty>Reading the rules…</Empty>
  const data = newer(read, put)
  const saved = (v: View | null) => {
    if (v) setPut(was => (was ? newer(v, was) : v))
    reload()
  }
  const app = data.apps.find(a => a.id === route.tab) ?? data.apps[0]
  const topics = topicsOf(app)
  const topic = topics.find(o => o.id === route.id) ?? topics[0]
  const open = (o: Topic) => pin({ tab: app.id, id: o.id })
  const step = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    const to = by ? topics[topics.indexOf(topic) + by] : undefined
    if (!to) return
    e.preventDefault()
    open(to)
    const list = e.currentTarget as HTMLElement
    list.querySelector<HTMLElement>(`[data-open="${to.id}"]`)?.focus()
  }
  return (
    <div class="page">
      <main class="main" aria-label="Automations">
        <PageTools>
          <span class="sub ellipsis">What happens on its own when something changes</span>
        </PageTools>
        <div class="auto-tabs">
          <div role="tablist" aria-label="Apps" class="tabs">
            {data.apps.map(a => (
              <button type="button" key={a.id} role="tab" class="tab" aria-selected={a.id === app.id} data-app={a.id} onClick={() => go({ screen: Screen.Automations, tab: a.id })}>
                {a.name} <Pill>{onCount(data, a)}</Pill>
              </button>
            ))}
          </div>
          <Where app={app} board={data.board} />
        </div>
        <div class="auto-body">
          <nav class="auto-list" aria-label={`${app.name} rules`} onKeyDown={step}>
            {app.groups.map(g => (
              <div key={g.name}>
                <h2 class="side-label">{g.name}</h2>
                {g.topics.map(o => (
                  <Line key={o.id} v={data} app={app} o={o} isOpen={o.id === topic.id} open={() => open(o)} />
                ))}
              </div>
            ))}
          </nav>
          <Panel key={`${app.id}:${topic.id}`} v={data} app={app.id} o={topic} saved={saved} />
        </div>
      </main>
    </div>
  )
}

function Line({ v, app, o, isOpen, open }: { v: View; app: AppView; o: Topic; isOpen: boolean; open: () => void }) {
  const { answer, label, more } = summaryOf(o, rowsOf(v, app.id, o))
  return (
    <button type="button" class="link side-row line auto-line" aria-current={isOpen ? 'true' : undefined} data-open={o.id} data-answer={answer} title={`${o.name}: ${label}`} onClick={open}>
      <Mark answer={answer} />
      <span class="grow ellipsis">{o.name}</span>
      <span class="auto-word">
        {label}
        {more > 0 && <span class="sub">+{more}</span>}
      </span>
    </button>
  )
}

function Where({ app, board }: { app: AppView; board: View['board'] }) {
  if (app.id === App.Sessions) return null
  const isOff = isForge(app.id) ? !app.where.length : !board
  const isUnread = app.id === App.Jira && !board && app.where.length > 0
  const what = app.id === App.Jira ? (board ? `${board.name} board` : isUnread ? 'The board hasn’t been read yet. Tickets reads it.' : 'Jira rules follow the columns of your Tickets board. Log in to Jira and pick a board first.') : isOff ? `${app.name} is off, so none of these run.` : app.where.join(', ')
  return (
    <p class="sub auto-where" data-testid="automations-where">
      {what}{' '}
      <button type="button" class="text-link" onClick={() => void go(isUnread ? { screen: Screen.Tickets } : { screen: Screen.Settings, id: app.id })}>
        {isUnread ? 'Open Tickets' : isOff ? `Set up ${app.name} in Settings` : 'Change in Settings'}
      </button>
    </p>
  )
}
