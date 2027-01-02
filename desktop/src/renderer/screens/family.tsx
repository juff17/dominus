import type { ComponentChildren } from 'preact'
import { refWord } from '../../../../backend/core/pr-label.ts'
import { type Agent, type AgentPr, D, MonitorState, type PastMonitor, type ProposalSummary, Screen, go, openAgent, opened, stopMonitor, useLive, useAges } from '../api.ts'
import { useGotLast } from '../endpoints.ts'
import { Ago, Badge, Ink, MarkedState, Row, Shimmer, StateWords } from '../parts.tsx'
import { STATE, Tone } from '../states.ts'
import { Glyph, ICON, Icon, Marked } from '../icons.tsx'
import type { Mark } from '../marks.ts'
import { doingOf, lookOfApproval } from './approval-look.ts'
import { openApproval } from './approval-send.ts'
import { nameOf } from './board.tsx'
import { type Facts, type Member, type PrNode, type Waits, factsOf, isWatching, liveMonitors, memberLabel, memberState, placeWaits, rowKey, treeOf, watchOf } from './family-model.ts'
import { rowText } from './monitor-approvals-model.ts'
import type { Pr } from '../../../../backend/services/monitors/api.ts'
import { RUN_LOOK } from './running-model.ts'
import { PR_STATE } from './ticket-pr.tsx'
import { type TicketOf, openLink, useTicketOf } from './worklinks.ts'
import { Button, IconButton, classes } from '../button.tsx'

export const openSession = (id: string, agent: Agent | undefined): void => void (agent ? openAgent(agent) : go({ screen: Screen.Session, agentId: id }))

export function useFacts(): (url: string) => { facts: Facts; pipeline: Pr['pipeline'] } | null {
  const prs = useGotLast('GET /v1/prs').data?.prs
  return url => {
    const pr = prs?.find(p => p.url === url)
    return pr ? { facts: factsOf(pr), pipeline: pr.pipeline } : null
  }
}

export function useMemberState(m: Member): { agent: Agent | undefined; glyph: Mark; tone: Tone; text: string; isUrgent: boolean } {
  const { snapshot } = useLive()
  const agent = snapshot?.agents.find(a => a.id === m.id)
  const waits = snapshot?.proposals.filter(p => p.agentId === m.id).length ?? 0
  const text = useAges(ago => memberState(m, agent, waits, ago).text)
  const { look } = memberState(m, agent, waits, () => '')
  return { agent, glyph: STATE[look].glyph, tone: STATE[look].tone, text, isUrgent: look === 'needs' }
}

function LinkRow({ icon, name, detail, pill, title, testId, url }: { icon: string; name: string; detail: string; pill?: ComponentChildren; title: string; testId: string; url: string | null }) {
  const inner = (
    <>
      <Icon d={icon} size={14} width={2} tone={Tone.Quiet} />
      <span class="mono tree-ref">{name}</span>
      {pill}
      <span class="sub ellipsis grow tree-note">{detail}</span>
    </>
  )
  if (!url)
    return (
      <div class="tree-link" data-testid={testId}>
        {inner}
      </div>
    )
  return (
    <Row isLine aria-label={title} title={detail ? `${title}: ${detail}` : title} data-testid={testId} onClick={() => openLink(url)}>
      {inner}
      <Icon d={ICON.external} size={12} width={2.2} tone={Tone.Quiet} />
    </Row>
  )
}

function Stop({ m, owner }: { m: { key: string; description: string }; owner: string }) {
  return (
    <IconButton icon={ICON.stop} isSmall isStop label={`Stop monitor ${m.description}`} title="Stop monitor" onClick={() => void stopMonitor(m, owner)} />
  )
}

function ApprovalLink({ p }: { p: ProposalSummary }) {
  const { top, sub, isFailed } = rowText(p)
  const look = lookOfApproval(p)
  return (
    <Row isLine data-approval={p.id} aria-label={`Open approval: ${top}`} title={[top, sub].join('\n')} onClick={() => openApproval(p)}>
      <span aria-hidden="true" class="tree-glyph in-tone" data-tone={look.tone}>
        <Glyph mark={look.glyph} />
      </span>
      <span class={classes('ellipsis grow', p.isRunning && 'sub')}>{top}</span>
      {p.isRunning ? (
        <Shimmer class="tree-note sub">{doingOf(p)}</Shimmer>
      ) : (
        <span class="tree-note in-tone" data-tone={isFailed ? Tone.Danger : Tone.Quiet}>
          {isFailed ? 'failed' : <Ago at={p.at} />}
        </span>
      )}
    </Row>
  )
}

function MemberWithApprovals({ m, isHere, waits = [] }: { m: Member; isHere: boolean; waits?: ProposalSummary[] }) {
  return (
    <>
      <MemberRow m={m} isHere={isHere} />
      {waits.length > 0 && (
        <div class="tree-kids">
          {waits.map(p => (
            <div key={p.id} class="tree-kid">
              <ApprovalLink p={p} />
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function MemberRow({ m, isHere }: { m: Member; isHere: boolean }) {
  const { agent, glyph, tone, text, isUrgent } = useMemberState(m)
  const watch = isWatching(m) && agent ? watchOf(agent) : undefined
  return (
    <div class="tree-member" data-member={m.id}>
      <Row isLine isOn={isHere} title={m.title} onClick={() => openSession(m.id, agent)}>
        <Ink aria-hidden="true" class="tree-glyph" tone={tone}>
          <Glyph mark={glyph} />
        </Ink>
        <b class="ellipsis grow">{memberLabel(m)}</b>
        <span class="tree-note in-tone" data-tone={isUrgent ? 'warn' : 'quiet'}>
          <StateWords class="flows" mark={glyph}>{text}</StateWords>
        </span>
      </Row>
      {watch && agent && <Stop m={watch} owner={nameOf(agent)} />}
    </div>
  )
}

function PrTree({ node: { family: f, agents }, id, facts, under }: { node: PrNode; id: string; facts: Facts | null; under: Waits<ProposalSummary>['under'] }) {
  const word = refWord(f.ref)
  const rest = facts && [facts.reviews, ...(facts.branch ? [facts.branch] : [])]
  return (
    <>
      <LinkRow
        icon={ICON.pr}
        name={f.ref}
        detail={f.repo.split('/').at(-1) ?? f.repo}
        title={`Open ${word} ${f.ref}`}
        testId="session-pr"
        url={f.url}
        pill={
          f.state !== 'unknown' && <Badge isSmall tone={PR_STATE[f.state].tone}>{PR_STATE[f.state].name}</Badge>
        }
      />
      {(rest || agents.length > 0) && (
        <div class="tree-kids">
          {rest && facts && (
            <div class="tree-facts" data-testid="pr-facts">
              <span class="in-tone" data-tone={facts.checks.tone}>
                <MarkedState>{facts.checks.text}</MarkedState>
              </span>
              <span class="sub">
                {rest.map((l, i) => (
                  <span key={l.text} class="in-tone" data-tone={l.tone}>
                    {i > 0 && ' · '}
                    <Marked>{l.text}</Marked>
                  </span>
                ))}
              </span>
            </div>
          )}
          {agents.map(m => (
            <div key={m.id} class="tree-kid">
              <MemberWithApprovals m={m} isHere={m.id === id} waits={under.get(rowKey(f.key, m.id))} />
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function MonitorNote({ description, state }: { description: string; state: MonitorState }) {
  return (
    <span class="tree-link grow" title={description}>
      <Ink aria-hidden="true" class="tree-glyph" tone={RUN_LOOK[state].tone}>
        <Glyph mark={RUN_LOOK[state].glyph} />
      </Ink>
      <span class="ellipsis grow">{description}</span>
      <span class="tree-note in-tone" data-tone={state === MonitorState.Action ? 'warn' : 'quiet'}>
        {RUN_LOOK[state].name.toLowerCase()}
      </span>
    </span>
  )
}

export function WorkTree({ id, agent, tickets, prs, ended }: { id: string; agent?: Agent; tickets: readonly string[]; prs: readonly AgentPr[]; ended: readonly PastMonitor[] }) {
  const { snapshot } = useLive()
  const facts = useFacts()
  const ticketOf = useTicketOf()
  const board = useGotLast('GET /v1/tickets').data?.tickets
  const tree = treeOf(id, { tickets, prs }, snapshot?.families ?? [], snapshot?.agents ?? [])
  const isWatcher = [...tree.prs, ...tree.tickets.flatMap(t => t.prs)].some(n => n.agents.some(m => m.id === id && isWatching(m)))
  const shown = agent && isWatcher ? watchOf(agent)?.key : undefined
  const others = agent ? liveMonitors(agent).filter(m => m.key !== shown) : []
  const { under, loose } = placeWaits(id, tree, snapshot?.proposals ?? [])
  if (!tree.tickets.length && !tree.prs.length && !loose.length && !others.length && !ended.length) return null
  const branch = (node: PrNode) => <PrTree node={node} id={id} facts={facts(node.family.url)?.facts ?? null} under={under} />
  return (
    <section aria-label="Work" class="tree">
      <h2 class="side-label">Work</h2>
      {tree.tickets.map(t => (
        <div key={t.key}>
          <LinkRow icon={ICON.tickets} name={t.key} detail={board?.find(b => b.key === t.key)?.title ?? ''} title={`Open ${t.key} in Jira`} testId="session-ticket" url={linkOf(ticketOf(t.key))} />
          <div class="tree-kids">
            {t.agents.map(m => (
              <div key={m.id} class="tree-kid">
                <MemberWithApprovals m={m} isHere={m.id === id} waits={under.get(rowKey(t.key, m.id))} />
              </div>
            ))}
            {t.prs.map(node => (
              <div key={node.family.key} class="tree-kid">
                {branch(node)}
              </div>
            ))}
          </div>
        </div>
      ))}
      {tree.prs.map(node => (
        <div key={node.family.key}>{branch(node)}</div>
      ))}
      {loose.map(p => (
        <ApprovalLink key={p.id} p={p} />
      ))}
      {agent &&
        others.map(m => (
          <div key={m.key} class="tree-member" data-own-monitor={m.key}>
            <MonitorNote description={m.description} state={m.state} />
            <Stop m={m} owner={nameOf(agent)} />
          </div>
        ))}
      {ended.map(m => (
        <div key={m.description} class="tree-member" data-ended-monitor={m.description}>
          <MonitorNote description={m.description} state={MonitorState.Ended} />
        </div>
      ))}
    </section>
  )
}

const linkOf = ([t]: TicketOf[]): string | null => t?.url ?? null

export function OpenIn({ folder, terminal }: { folder: string | null; terminal?: { title?: string; onClick: () => void } }) {
  if (!folder && !terminal) return null
  const button = (icon: string, label: string, name: string, onClick: () => void, title = name) => (
    <Button aria-label={name} title={title} onClick={onClick}>
      <Icon d={icon} size={14} width={2} tone={Tone.Quiet} />
      {label}
    </Button>
  )
  return (
    <section aria-label="Open in">
      <h2 class="side-label">Open in</h2>
      <div class="open-in">
      {folder && button(ICON.code, 'Editor', 'Open in editor', () => void D().open.editor(folder).then(opened))}
      {folder && button(ICON.folder, 'Folder', 'Open folder', () => void D().open.path(folder).then(opened))}
      {terminal && button(ICON.terminal, 'Terminal', 'Show in terminal', terminal.onClick, terminal.title)}
      </div>
    </section>
  )
}
