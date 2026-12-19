import { useEffect } from 'preact/hooks'
import { type Agent, type ProposalSummary, RunGroup, Screen, ago, go, home, pin, useLive } from '../api.ts'
import { Empty, ICON, Icon, STATE } from '../ui.tsx'
import { ageOf } from './board.tsx'
import { briefOf, memberLabel } from './family-model.ts'
import { openSession, useFacts, useMemberState } from './family.tsx'
import { MonitorActions } from './monitoractions.tsx'
import { type Waiting, approvalKey, approvalOfKey, inOrder, waitsOf } from './monitor-approvals-model.ts'
import { ApprovalPane, ApprovalRows } from './monitor-approvals.tsx'
import { MonitorPanes } from './monitorpanes.tsx'
import { pipelinesOf } from './monitor-pipelines-model.ts'
import { Pipelines } from './monitor-pipelines.tsx'
import { KIND, type RunKid, type RunWork, type Running, STATE_COLOR, STATE_GLYPH, agentOfKey, firstOf, lastAt, lastLine, worksOf } from './running-model.ts'

const GROUPS = [
  [RunGroup.Needs, '▲ NEEDS YOU', 'var(--peach)'],
  [RunGroup.Watching, '◉ WATCHING', 'var(--rose)'],
  [RunGroup.Ended, '✓ ENDED', 'var(--subtext0)'],
] as const

const glyphOf = (m: Running) => (m.waits.length && m.state === 'action' ? { glyph: STATE_GLYPH.watching, color: STATE_COLOR.watching } : { glyph: STATE_GLYPH[m.state], color: STATE_COLOR[m.state] })
const textOf = (m: Running): string => lastLine(m) || (m.waits.length ? `${m.waits.length} to approve` : '')

const show = (id: string) => void go({ screen: Screen.Monitors, tab: 'running', id })

export function RunningView({ list, sel }: { list: Running[]; sel?: string }) {
  const { snapshot } = useLive()
  const works = worksOf(list, snapshot?.families ?? [], snapshot?.agents ?? [])
  const first = firstOf(works)
  const at = sel ?? first
  const asks = inOrder(works, GROUPS.map(([g]) => g), snapshot?.proposals ?? [])
  useEffect(() => {
    if (!sel && first) pin({ id: first })
  }, [sel, first])
  if (!list.length) return <Empty>No monitors running. Attach one to a PR, or watch a pipeline.</Empty>
  const row = list.find(m => m.key === at)
  const asked = approvalOfKey(at)
  const ask = asked === null ? undefined : asks.find(x => x.p.id === asked)
  const picked = agentOfKey(at)
  const kid = picked ? works.flatMap(w => w.kids.map(k => ({ work: w, kid: k }))).find(x => x.kid.member.id === picked) : undefined
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16 }}>
      <section class="stack" aria-label="Running monitors" style={{ width: 'clamp(260px, 34%, 420px)', flexShrink: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 14, overflow: 'auto' }}>
        {GROUPS.map(([g, name, color]) => {
          const inGroup = works.filter(w => w.group === g)
          if (!inGroup.length) return null
          return (
            <div key={g} data-run-group={g} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h2 style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color, padding: '0 8px' }}>{name}</h2>
              {inGroup.map(w => (w.family ? <Work key={w.id} w={w} at={at} asks={asks} /> : <Single key={w.id} m={w.row} at={at} asks={asks} />))}
            </div>
          )
        })}
      </section>
      {ask ? <ApprovalPane at={ask} list={asks} agent={snapshot?.agents.find(a => a.id === ask.row.agentId)} /> : row ? <MonitorPane m={row} /> : kid ? <AgentPane kid={kid.kid} work={kid.work} /> : sel && <Empty>{asked === null ? 'That monitor has gone.' : 'That one was settled or dismissed.'} Pick another on the left.</Empty>}
    </div>
  )
}

function Work({ w, at, asks }: { w: RunWork; at?: string; asks: Waiting[] }) {
  const f = w.family
  const brief = briefOf(useFacts()(f?.url ?? '')) ?? (f?.state === 'merged' ? { text: 'merged', color: 'var(--green)' } : null)
  if (!f) return null
  const look = w.group === RunGroup.Needs ? STATE.needs : w.group === RunGroup.Watching ? STATE.watching : STATE.done
  const title = f.title || w.row.target
  return (
    <article aria-label={`${f.repo} ${f.ref}`} data-family={f.key}>
      <header class="run-head">
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span aria-hidden="true" class="run-glyph" style={{ color: look.color }}>
            {look.glyph}
          </span>
          <h3 class="ellipsis grow" title={title}>
            {title}
          </h3>
          <span class="sub" style={{ fontSize: 11 }}>
            {ago(Math.max(...w.kids.flatMap(k => (k.row ? [lastAt(k.row)] : []))))}
          </span>
        </span>
        <span class="run-refs">
          {f.ticket && (
            <span class="agent-ref mono">
              <Icon d={ICON.tickets} size={11} width={2} />
              {f.ticket}
            </span>
          )}
          <span class="agent-ref mono ellipsis">
            <Icon d={ICON.pr} size={11} width={2} />
            {w.row.target}
          </span>
          <span class="grow" />
          {brief && <span style={{ color: brief.color, whiteSpace: 'nowrap' }}>{brief.text}</span>}
        </span>
      </header>
      <div class="tree-kids">
        {w.kids.map(k => (
          <div key={k.id} class="tree-kid">
            <Kid k={k} isAt={k.id === at} />
            {k.row && <Asks m={k.row} at={at} asks={asks} />}
          </div>
        ))}
      </div>
    </article>
  )
}

function Asks({ m, at, asks }: { m: Running; at?: string; asks: Waiting[] }) {
  return <ApprovalRows waits={waitsOf(m, asks.map(x => x.p))} list={asks} at={at} />
}

function Kid({ k, isAt }: { k: RunKid; isAt: boolean }) {
  const look = useMemberState()(k.member)
  const { row } = k
  const glyph = row ? glyphOf(row) : look
  const text = row ? textOf(row) : look.text
  const at = row ? lastAt(row) : look.agent && ageOf(look.agent)
  return (
    <button type="button" class={`link row run-kid ${isAt ? 'sel' : ''}`} aria-current={isAt ? 'page' : undefined} {...(row ? { 'data-monitor': row.key } : { 'data-member': k.member.id })} title={k.member.title} onClick={() => show(k.id)}>
      <span aria-hidden="true" class="tree-glyph" style={{ color: glyph.color }}>
        {glyph.glyph}
      </span>
      <span class="ellipsis" style={{ fontWeight: 600 }}>
        {memberLabel(k.member)}
      </span>
      <span class="ellipsis" style={{ fontSize: 12, color: !row && look.isUrgent ? 'var(--peach)' : 'var(--subtext0)' }}>
        {text}
      </span>
      <span class="sub" style={{ fontSize: 11 }}>
        {row ? ago(at) : ''}
      </span>
    </button>
  )
}

function Single({ m, at, asks }: { m: Running; at?: string; asks: Waiting[] }) {
  const isAt = m.key === at
  const { glyph, color } = glyphOf(m)
  return (
    <div>
      <button type="button" class={`link row ${isAt ? 'sel' : ''}`} aria-current={isAt ? 'page' : undefined} data-monitor={m.key} onClick={() => show(m.key)} style={{ width: '100%', display: 'grid', gridTemplateColumns: '18px 46px minmax(0,1fr) auto', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8 }}>
        <span style={{ color }}>{glyph}</span>
        <span class="kind" style={{ justifySelf: 'start' }}>
          {KIND[m.kind]}
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <span class="ellipsis" style={{ fontWeight: 600 }}>
            {m.target || m.title}
          </span>
          <span class="ellipsis sub" style={{ fontSize: 11.5 }}>
            {textOf(m)}
          </span>
        </span>
        <span class="sub" style={{ fontSize: 11 }}>
          {ago(lastAt(m))}
        </span>
      </button>
      <div class="run-asks">
        <Asks m={m} at={at} asks={asks} />
      </div>
    </div>
  )
}

const placeOf = (a: Agent): string => `${a.branch ? `${a.branch} · ` : ''}⑂ ${home(a.cwd)}`

function AgentPane({ kid: { member: m }, work }: { kid: RunKid; work: RunWork }) {
  const { snapshot } = useLive()
  const { agent, text, color } = useMemberState()(m)
  const waits = (snapshot?.proposals ?? []).filter(p => p.agentId === m.id)
  return (
    <aside aria-label="Selected agent" class="stack run-agent">
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
        <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <span class="kind">{memberLabel(m)}</span>
            <span class="sub mono ellipsis">{work.row.target}</span>
            <span style={{ color, whiteSpace: 'nowrap' }}>{text}</span>
          </span>
          <h2 style={{ fontSize: 17 }}>{m.title || 'An agent that has ended'}</h2>
          {agent && (
            <span class="sub" style={{ fontSize: 12 }}>
              {placeOf(agent)}
            </span>
          )}
        </div>
        <button type="button" class="b b-accent" onClick={() => openSession(m.id, agent)}>
          {agent ? 'Go to session' : 'Open from Past'}
        </button>
      </div>
      <AgentWaits waits={waits} />
      {agent?.last && (
        <section aria-label="Last message" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h3 style={{ fontSize: 13 }}>{agent.last.who === 'you' ? 'You said last' : 'It said last'}</h3>
          <p style={{ margin: 0, overflowWrap: 'anywhere' }}>{agent.last.text}</p>
        </section>
      )}
    </aside>
  )
}

function AgentWaits({ waits }: { waits: ProposalSummary[] }) {
  if (!waits.length) return null
  return (
    <section aria-label="Waiting for you" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h3 style={{ fontSize: 13 }}>Waiting for you · {waits.length}</h3>
      {waits.map(p => (
        <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(255, 160, 77, 0.07)', border: '1px solid rgba(255, 160, 77, 0.35)' }}>
          <span style={{ color: 'var(--peach)', fontWeight: 700 }}>▲</span>
          <span class="grow">
            <b>{p.title}</b> <span class="sub">· {ago(p.at)} ago</span>
          </span>
          <button type="button" class="b b-accent" onClick={() => show(approvalKey(p.id))}>
            Review
          </button>
        </div>
      ))}
    </section>
  )
}

export function MonitorPane({ m }: { m: Running }) {
  const { snapshot } = useLive()
  const agent = snapshot?.agents.find(a => a.id === m.agentId)
  const mon = agent?.monitors.find(x => x.key === m.key)
  const handed = (snapshot?.handed ?? []).filter(p => m.handed?.includes(p.id))
  const pipes = pipelinesOf(mon?.history ?? [], mon?.event ?? m.lastEvent)
  return (
    <MonitorPanes id={m.key} history={mon?.history} event={mon?.event ?? m.lastEvent} agent={agent}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
        <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span class="kind">{KIND[m.kind]}</span>
            <span class="sub mono" style={{ fontSize: 12 }}>
              {m.target}
            </span>
          </span>
          <h2 style={{ fontSize: 17 }}>{mon?.description ?? m.title}</h2>
          {agent && (
            <span class="sub" style={{ fontSize: 12 }}>
              {placeOf(agent)}
            </span>
          )}
        </div>
        <MonitorActions m={m} agent={agent} description={mon?.description ?? m.title} />
      </div>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12.5 }}>
        {agent?.model && (
          <span>
            <span class="sub">model</span> {agent.model}
          </span>
        )}
        {mon?.kind && (
          <span>
            <span class="sub">kind</span> {mon.kind}
          </span>
        )}
        <span>
          <span class="sub">age</span> {ago(m.startedAt)}
        </span>
        {m.ended && (
          <span>
            <span class="sub">ended</span> {m.ended.reason}
          </span>
        )}
      </div>
      {pipes.length > 0 && <Pipelines pipes={pipes} />}
      {handed.length > 0 && (
        <section aria-label="Handed back" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 style={{ fontSize: 13 }}>Handed back · {handed.length}</h3>
          {handed.map(p => (
            <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--surface0)' }}>
              <span class="sub">↩</span>
              <span class="grow">
                <b>{p.title}</b> <span class="sub">· approved, the session does it now</span>
              </span>
            </div>
          ))}
        </section>
      )}
    </MonitorPanes>
  )
}
