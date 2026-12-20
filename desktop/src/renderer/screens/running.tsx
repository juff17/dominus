import type { ComponentChildren } from 'preact'
import { useEffect } from 'preact/hooks'
import { modelName } from '../../../../backend/settings/models.ts'
import { type Agent, type ProposalSummary, RunGroup, Screen, ago, go, home, pin, useLive } from '../api.ts'
import { GlyphBox, Pill, Tag } from '../parts.tsx'
import { type Look, STATE, Tone } from '../states.ts'
import { Empty, ICON, Icon } from '../ui.tsx'
import { ageOf } from './board.tsx'
import { memberLabel, troubleOf } from './family-model.ts'
import { openSession, useFacts, useMemberState } from './family.tsx'
import { MonitorActions } from './monitoractions.tsx'
import { type Waiting, approvalKey, approvalOfKey, inOrder, waitsOf } from './monitor-approvals-model.ts'
import { ApprovalPane, ApprovalRows } from './monitor-approvals.tsx'
import { AgentPanes, MonitorPanes } from './monitorpanes.tsx'
import { pipelinesOf } from './monitor-pipelines-model.ts'
import { Pipelines } from './monitor-pipelines.tsx'
import { tallyOfPr } from './wheel-model.ts'
import { Wheel } from './wheel.tsx'
import { KIND, RUN_LOOK, type RunKid, type RunWork, type Running, agentOfKey, firstOf, lastAt, lastLine, runningOf, worksOf } from './running-model.ts'

const GROUPS = [
  [RunGroup.Needs, STATE.needs],
  [RunGroup.Watching, STATE.watching],
] as const

const HANDED = { glyph: '↩', tone: Tone.Info }

const glyphOf = (m: Running): Look => (m.waits.length && m.state === 'action' ? RUN_LOOK.watching : RUN_LOOK[m.state])
const textOf = (m: Running): string => lastLine(m) || (m.waits.length ? `${m.waits.length} to approve` : '')

const show = (id: string) => void go({ screen: Screen.Monitors, tab: 'running', id })

export function RunningView({ list, sel }: { list: Running[]; sel?: string }) {
  const { snapshot } = useLive()
  const works = worksOf(runningOf(list), snapshot?.families ?? [], snapshot?.agents ?? [])
  const first = firstOf(works)
  const at = sel ?? first
  const asks = inOrder(works, GROUPS.map(([g]) => g), snapshot?.proposals ?? [])
  useEffect(() => {
    if (!sel && first) pin({ id: first })
  }, [sel, first])
  const row = list.find(m => m.key === at)
  if (!works.length && !row) return <Empty>No monitors running. Add one to a PR, or watch a pipeline.</Empty>
  const asked = approvalOfKey(at)
  const ask = asked === null ? undefined : asks.find(x => x.p.id === asked)
  const picked = agentOfKey(at)
  const kid = picked ? works.flatMap(w => w.kids.map(k => ({ work: w, kid: k }))).find(x => x.kid.member.id === picked) : undefined
  return (
    <div class="run-view">
      <section class="stack run-list" aria-label="Running monitors">
        {!works.length && <Empty isSmall>No monitors running.</Empty>}
        {GROUPS.map(([g, look]) => {
          const inGroup = works.filter(w => w.group === g)
          if (!inGroup.length) return null
          return (
            <div key={g} data-run-group={g} class="run-group">
              <h2 class="side-label" data-tone={look.tone}>
                {look.name}
              </h2>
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
  const { facts, pipeline } = useFacts()(f?.url ?? '') ?? {}
  const brief = troubleOf(facts ?? null) ?? (f?.state === 'merged' ? { text: 'merged', color: 'var(--merged)' } : null)
  if (!f) return null
  const look = w.group === RunGroup.Needs ? STATE.needs : STATE.watching
  const title = f.title || w.row.target
  return (
    <article aria-label={`${f.repo} ${f.ref}`} data-family={f.key}>
      <header class="run-head">
        <span class="run-title">
          <span aria-hidden="true" class="run-glyph" style={{ color: look.color }}>
            {look.glyph}
          </span>
          <h3 class="ellipsis grow" title={title}>
            {title}
          </h3>
          <span class="age">{ago(Math.max(...w.kids.flatMap(k => (k.row ? [lastAt(k.row)] : []))))}</span>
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
          {brief && <span class="ellipsis run-brief" style={{ color: brief.color }} title={brief.text}>{brief.text}</span>}
          <Wheel tally={pipeline ? tallyOfPr(pipeline) : null} />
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
    <button type="button" class={`link side-row run-kid ${isAt ? 'sel' : ''}`} aria-current={isAt ? 'page' : undefined} {...(row ? { 'data-monitor': row.key } : { 'data-member': k.member.id })} title={k.member.title} onClick={() => show(k.id)}>
      <span aria-hidden="true" class="tree-glyph" style={{ color: glyph.color }}>
        {glyph.glyph}
      </span>
      <b class="ellipsis">{memberLabel(k.member)}</b>
      <span class="ellipsis tree-note in-tone" data-tone={!row && look.isUrgent ? Tone.Warn : Tone.Quiet}>
        {text}
      </span>
      <span class="age">{row ? ago(at) : ''}</span>
    </button>
  )
}

function Single({ m, at, asks }: { m: Running; at?: string; asks: Waiting[] }) {
  const isAt = m.key === at
  const { glyph, color } = glyphOf(m)
  return (
    <div>
      <button type="button" class={`link side-row run-one ${isAt ? 'sel' : ''}`} aria-current={isAt ? 'page' : undefined} data-monitor={m.key} onClick={() => show(m.key)}>
        <span style={{ color }}>{glyph}</span>
        <span>
          <Tag>{KIND[m.kind]}</Tag>
        </span>
        <span class="run-said">
          <b class="ellipsis">{m.target || m.title}</b>
          <span class="ellipsis sub">{textOf(m)}</span>
        </span>
        <span class="age">{ago(lastAt(m))}</span>
      </button>
      <div class="run-asks">
        <Asks m={m} at={at} asks={asks} />
      </div>
    </div>
  )
}

const placeOf = (a: Agent): string => `${a.branch ? `⑂ ${a.branch} · ` : ''}${home(a.cwd)}`

type PaneHeadProps = { kind: string; target: string; state?: ComponentChildren; title: string; agent?: Agent; children: ComponentChildren }
const PaneHead = ({ kind, target, state, title, agent, children }: PaneHeadProps) => (
  <div class="run-pane-head">
    <div class="grow">
      <span class="run-tags">
        <Tag>{kind}</Tag>
        <span class="sub mono ellipsis">{target}</span>
        {state}
      </span>
      <h2 class="pane-title">{title}</h2>
      {agent && <span class="sub">{placeOf(agent)}</span>}
    </div>
    {children}
  </div>
)

function AgentPane({ kid: { member: m }, work }: { kid: RunKid; work: RunWork }) {
  const { snapshot } = useLive()
  const { agent, text, color } = useMemberState()(m)
  const waits = (snapshot?.proposals ?? []).filter(p => p.agentId === m.id)
  return (
    <AgentPanes id={m.id} agent={agent}>
      <PaneHead kind={memberLabel(m)} target={work.row.target} state={<span style={{ color, whiteSpace: 'nowrap' }}>{text}</span>} title={m.title || 'This agent has ended'} agent={agent}>
        <button type="button" class="b b-accent" onClick={() => openSession(m.id, agent)}>
          {agent ? 'Go to session' : 'Open from Past'}
        </button>
      </PaneHead>
      <AgentWaits waits={waits} />
    </AgentPanes>
  )
}

function AgentWaits({ waits }: { waits: ProposalSummary[] }) {
  if (!waits.length) return null
  return (
    <section aria-label="To approve" class="run-cards">
      <h3 class="sect">
        To approve <Pill tone={Tone.Warn}>{waits.length}</Pill>
      </h3>
      {waits.map(p => (
        <div key={p.id} class="card" data-tone={Tone.Warn}>
          <GlyphBox look={STATE.needs} />
          <span class="grow">
            <b>{p.title}</b> <span class="sub">· {ago(p.at)} ago</span>
          </span>
          <button type="button" class="b b-accent b-small" onClick={() => show(approvalKey(p.id))}>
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
      <PaneHead kind={KIND[m.kind]} target={m.target} title={mon?.description ?? m.title} agent={agent}>
        <MonitorActions m={m} agent={agent} description={mon?.description ?? m.title} />
      </PaneHead>
      <div class="facts-line">
        {agent?.model && (
          <span>
            <span class="sub">Model</span> {modelName(agent.model)}
          </span>
        )}
        {mon?.kind && (
          <span>
            <span class="sub">Kind</span> {mon.kind}
          </span>
        )}
        <span>
          <span class="sub">Age</span> {ago(m.startedAt)}
        </span>
        {m.ended && (
          <span>
            <span class="sub">Ended</span> {m.ended.reason}
          </span>
        )}
      </div>
      {pipes.length > 0 && <Pipelines pipes={pipes} url={m.url ?? ''} />}
      {handed.length > 0 && (
        <section aria-label="Handed back" class="run-cards">
          <h3 class="sect">
            Handed back <Pill>{handed.length}</Pill>
          </h3>
          {handed.map(p => (
            <div key={p.id} class="card">
              <GlyphBox look={HANDED} />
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
