import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { holds } from '../../../../backend/core/find.ts'
import { isGitLab, prRef } from '../../../../backend/core/pr-label.ts'
import { Dialog, MonitorState, Screen, ask, go, openAgent, openDialog, say, useLive } from '../api.ts'
import { actOn, useGotLast, useSettings } from '../endpoints.ts'
import { STATE, Tone } from '../states.ts'
import { Ages, Ink } from '../parts.tsx'
import { Glyph, ICON, Icon } from '../icons.tsx'
import { autoFocus, Hit, Scrim } from '../ui.tsx'
import { popAgent } from '../windows.ts'
import { NAV_PAGES } from '../navpages.ts'
import { nameOf, whereOf } from './board.tsx'
import { MOST_SHOWN, openChat, useChatAgent, useChats } from './chats.tsx'
import { HOW, pastFound, usePast } from './past.tsx'
import { assigneeOf, inPalette, statusOf } from './ticket-search.ts'

type Row = { id: string; glyph: ComponentChildren; tone: Tone; text: string; sub: ComponentChildren; said?: string; run: () => void; pop?: () => void; isStaying?: boolean }

async function restartStopped(agents: readonly { id: string; isStopped: boolean; jobId: string | null; isWatcher: boolean }[]): Promise<void> {
  const ids = agents.filter(a => a.isStopped && a.jobId && !a.isWatcher).map(a => a.id)
  if (!ids.length) return say({ isOk: false, message: 'No background agent is stopped' })
  const text = ids.length === 1 ? 'Restart the stopped background agent?' : `Restart all ${ids.length} stopped background agents?`
  if (await ask(text, 'Restart')) await actOn('POST /v1/agents/restart-stopped', {}, { agentIds: ids })
}

const CAP = 6
const TICKETS = 'Tickets'
const ACTIONS = 'Actions'
const CHATS = 'Said in chats'
const PAGES_IN_ACTIONS: ReadonlySet<Screen> = new Set([Screen.Logs, Screen.Approvals, Screen.Automations])
const keyOf = (name: string, r: Pick<Row, 'id'>) => `${name}\0${r.id}`

export function Palette() {
  const { snapshot } = useLive()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const [isAll, setIsAll] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => autoFocus(input.current), [])
  const prs = useGotLast('GET /v1/prs')
  const todos = useGotLast('GET /v1/todos', { done: false })
  const tickets = useGotLast('GET /v1/tickets')
  const settings = useSettings().data
  const past = usePast(q)
  const chats = useChats(q)
  const agentOf = useChatAgent()
  const ql = q.trim().toLowerCase()
  const has = (...s: string[]) => holds(q, s)
  const close = () => openDialog(null)
  const columns = tickets.data?.board?.columns ?? []
  const found = inPalette(tickets.data?.tickets ?? [], columns, q)
  const seventh = found[CAP]
  const showAll: Row[] =
    seventh && !isAll
      ? [
          {
            id: 'show-all',
            glyph: <Icon d={ICON.down} size={14} width={2} />,
            tone: Tone.Quiet,
            text: `Show ${found.length - CAP} more tickets`,
            sub: '',
            isStaying: true,
            run: () => {
              setIsAll(true)
              setSel(keyOf(TICKETS, { id: seventh.key }))
              input.current?.focus()
            },
          },
        ]
      : []
  const agents = (snapshot?.agents ?? []).filter(a => !a.isWatcher && a.role !== 'logs' && has(nameOf(a), a.repo, a.prompt)).slice(0, CAP)
  const ended = ql ? pastFound(past, new Set(snapshot?.agents.map(a => a.id))).slice(0, CAP) : []
  const listed = new Set([...agents, ...ended].map(a => a.id))
  const groups: [string, Row[]][] = [
    [
      'Agents',
      agents.map(a => {
        const s = a.isStopped ? STATE.stopped : STATE[a.state]
        return { id: a.id, glyph: <Glyph mark={s.glyph} />, tone: s.tone, text: nameOf(a), sub: `${whereOf(a)} · ${a.cmd || a.prompt.split('\n')[0]}`, run: () => openAgent(a), pop: () => popAgent(a) }
      }),
    ],
    [
      'Monitors and PRs',
      [
        ...(snapshot?.agents ?? []).flatMap(a =>
          a.monitors.filter(m => m.state !== MonitorState.Ended && has(m.description, a.repo)).map(m => ({ id: m.key, glyph: <Glyph mark={STATE.watching.glyph} />, tone: STATE.watching.tone, text: m.description, sub: m.event?.line ?? '', run: () => go({ screen: Screen.Monitors, id: m.key }) })),
        ),
        ...(prs.data?.prs ?? []).filter(p => has(p.title, p.repo, prRef(p.forge, p.number))).map(p => ({ id: p.url, glyph: <Icon d={ICON.pr} size={14} width={2} />, tone: Tone.Quiet, text: `${p.repo} ${prRef(p.forge, p.number)} · ${p.title}`, sub: isGitLab(p.forge) ? 'GitLab' : 'GitHub', run: () => go({ screen: Screen.Monitors, tab: 'prs' }) })),
      ],
    ],
    [
      TICKETS,
      [
        ...(isAll ? found : found.slice(0, CAP)).map(t => ({ id: t.key, glyph: <Icon d={ICON.tickets} size={14} width={2} />, tone: Tone.Quiet, text: `${t.key} · ${t.title}`, sub: [statusOf(t.column, columns), assigneeOf(t), t.type].filter(Boolean).join(' · '), run: () => go({ screen: Screen.Tickets, id: t.key }) })),
        ...showAll,
      ],
    ],
    ['Todos', (todos.data?.todos ?? []).filter(t => !t.doneAt && has(t.title, t.repo)).map(t => ({ id: t.id, glyph: <Icon d={ICON.todo} size={14} width={2} />, tone: Tone.Quiet, text: t.title, sub: t.repo, run: () => go({ screen: Screen.Todo, id: t.id }) }))],
    ['Pages', NAV_PAGES.filter(p => ql && !PAGES_IN_ACTIONS.has(p.id) && has(p.label)).map(p => ({ id: p.id, glyph: <Icon d={ICON[p.id]} size={14} width={2} />, tone: Tone.Quiet, text: p.label, sub: '', run: () => go({ screen: p.id }) }))],
    [
      ACTIONS,
      [
        { id: 'new-agent', glyph: <Icon d={ICON.plus} size={14} width={2} />, tone: Tone.Accent, text: q.trim() ? `New agent: ${q.trim()}` : 'New agent', sub: '', run: () => openDialog(Dialog.NewAgent, { prompt: q.trim() }) },
        { id: 'logs', glyph: <Icon d={ICON.logs} size={14} width={2} />, tone: Tone.Quiet, text: 'Logs', sub: 'Stream a service', run: () => go({ screen: Screen.Logs, tab: 'live' }) },
        { id: 'watchers', glyph: <Icon d={ICON.eye} size={14} width={2} />, tone: Tone.Quiet, text: 'Log watchers', sub: 'Logs › Watchers', run: () => go({ screen: Screen.Logs, tab: 'watchers' }) },
        { id: 'pipelines', glyph: <Icon d={ICON.monitors} size={14} width={2} />, tone: Tone.Quiet, text: 'Pipelines', sub: 'Monitors › Pipelines', run: () => go({ screen: Screen.Monitors, tab: 'pipelines' }) },
        { id: 'approvals', glyph: <Icon d={ICON.approvals} size={14} width={2} />, tone: Tone.Quiet, text: 'Approvals', sub: `${snapshot?.counts.proposals ?? 0} waiting`, run: () => go({ screen: Screen.Approvals }) },
        { id: 'automations', glyph: <Icon d={ICON.automations} size={14} width={2} />, tone: Tone.Quiet, text: 'Automations', sub: 'What happens on its own', run: () => go({ screen: Screen.Automations }) },
        { id: 'restart', glyph: <Icon d={ICON.refresh} size={14} width={2} />, tone: Tone.Quiet, text: 'Restart stopped agents', sub: '', run: () => void restartStopped(snapshot?.agents ?? []) },
      ].filter(r => has(r.text) || r.text.startsWith('New agent')),
    ],
    [
      'Settings',
      (settings?.sections ?? []).flatMap(s => s.rows.filter(r => r.key && r.label && ql && has(r.label, s.name)).map(r => ({ id: `${s.id}:${r.key}`, glyph: <Icon d={ICON.settings} size={14} width={2} />, tone: Tone.Quiet, text: `Settings › ${s.name} › ${r.label}`, sub: '', run: () => go({ screen: Screen.Settings, id: s.id }) }))),
    ],
    ['Past agents', ended.map(p => ({ id: p.id, glyph: <Glyph mark={HOW[p.how].glyph} />, tone: HOW[p.how].tone, text: p.title, sub: <Ages say={ago => [p.repo, p.worktree, ago(p.endedAt)].filter(Boolean).join(' · ')} />, run: () => go({ screen: Screen.Session, agentId: p.id, isPast: true }) }))],
    [
      CHATS,
      chats.chats
        .filter(c => !listed.has(c.id))
        .slice(0, MOST_SHOWN)
        .map(c => {
          const { agent, look } = agentOf(c)
          return { id: c.id, glyph: <Glyph mark={look.glyph} />, tone: look.tone, text: c.title, sub: '', said: c.said, run: () => openChat(c.id, agent), pop: agent && (() => popAgent(agent)) }
        }),
    ],
  ]
  const shown = groups.map(([name, rows]) => [name, name === TICKETS || name === ACTIONS || name === CHATS ? rows : rows.slice(0, CAP)] as [string, Row[]]).filter(([, rows]) => rows.length)
  const keys = shown.flatMap(([name, rows]) => rows.map(r => keyOf(name, r)))
  const flat = shown.flatMap(([, rows]) => rows)
  const at = Math.max(0, sel === null ? 0 : keys.indexOf(sel))
  const run = (r: Row | undefined, isPop = false) => {
    if (!r) return
    if (r.isStaying) return r.run()
    close()
    if (isPop && r.pop) r.pop()
    else r.run()
  }
  const move = (to: number) => {
    setSel(keys[to] ?? null)
    list.current?.querySelectorAll('[role=option]')[to]?.scrollIntoView({ block: 'nearest' })
  }
  let i = -1
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label="Search or run" class="dialog high pal">
        <label class="pal-box">
          <Icon d={ICON.search} tone={Tone.Accent} width={2} />
          <input
            aria-label="Search or run"
            placeholder="Search or run…"
            ref={input}
            value={q}
            onInput={e => {
              setQ((e.target as HTMLInputElement).value)
              setSel(null)
              setIsAll(false)
              list.current?.scrollTo({ top: 0 })
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                move(Math.min(at + 1, flat.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                move(Math.max(at - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                run(flat[at], e.ctrlKey || e.metaKey)
              }
            }}
          />
        </label>
        <div ref={list} class="stack pal-list" role="listbox" aria-label="Results">
          {shown.map(([name, rows]) => (
            <div key={name} class="pal-group">
              <span class="side-label">{name}</span>
              {rows.map(r => {
                i++
                const on = i === at
                const idx = i
                return (
                  <button type="button" class="link pal-row" key={keys[idx]} role="option" aria-selected={on} onMouseMove={() => setSel(keys[idx] ?? null)} onClick={e => run(r, e.ctrlKey || e.metaKey)}>
                    <Ink class="pal-mark" tone={r.tone}>
                      {r.glyph}
                    </Ink>
                    <span class="ellipsis grow">
                      <Hit text={r.text} q={q.trim()} /> <span class="sub">{r.said ? <Hit text={r.said} q={q.trim()} /> : r.sub}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <footer class="pal-foot">
          <span class="grow">
            <kbd>Ctrl+Enter</kbd> opens an agent in its own window
          </span>
          <span>{chats.isReading || chats.hasFailed ? chats.note : 'Agents, chats, PRs, tickets, todos, pages, settings and actions'}</span>
        </footer>
      </div>
    </>
  )
}
