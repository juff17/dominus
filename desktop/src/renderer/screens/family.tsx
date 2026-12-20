import type { ComponentChildren } from 'preact'
import { refWord } from '../../../../backend/core/pr-label.ts'
import { type Agent, type AgentPr, D, MonitorState, Screen, ago, go, openAgent, opened, stopMonitor, useApi, useLive } from '../api.ts'
import { STATE } from '../states.ts'
import { ICON, Icon } from '../ui.tsx'
import { nameOf } from './board.tsx'
import { type Facts, type Look, type Member, type PrNode, factsOf, liveMonitors, memberLabel, memberState, treeOf, watchOf } from './family-model.ts'
import type { Pr, PrList } from './monitors.tsx'
import { STATE_COLOR, STATE_GLYPH } from './running-model.ts'
import { PR_STATE } from './ticket-pr.tsx'
import { type TicketOf, openLink, useTicketOf } from './worklinks.ts'

const LOOK: Record<Look, { glyph: string; color: string }> = { ...STATE, stale: { glyph: STATE_GLYPH.stale, color: STATE_COLOR.stale }, ended: { glyph: '○', color: 'var(--sub)' } }

export const openSession = (id: string, agent: Agent | undefined): void => void (agent ? openAgent(agent) : go({ screen: Screen.Session, agentId: id }))

export function useFacts(): (url: string) => { facts: Facts; pipeline: Pr['pipeline'] } | null {
  const prs = useApi<PrList>('/v1/prs').data?.prs
  return url => {
    const pr = prs?.find(p => p.url === url)
    return pr ? { facts: factsOf(pr), pipeline: pr.pipeline } : null
  }
}

export function useMemberState(): (m: Member) => { agent: Agent | undefined; glyph: string; color: string; text: string; isUrgent: boolean } {
  const { snapshot } = useLive()
  return m => {
    const agent = snapshot?.agents.find(a => a.id === m.id)
    const { look, text } = memberState(m, agent, snapshot?.proposals.filter(p => p.agentId === m.id).length ?? 0, ago)
    return { agent, ...LOOK[look], text, isUrgent: look === 'needs' }
  }
}

function LinkRow({ icon, name, detail, pill, title, testId, url }: { icon: string; name: string; detail: string; pill?: ComponentChildren; title: string; testId: string; url: string | null }) {
  const inner = (
    <>
      <Icon d={icon} size={14} width={2} color="var(--sub)" />
      <span class="mono tree-ref">{name}</span>
      {pill}
      <span class="sub ellipsis grow" style={{ fontSize: 'var(--text-sm)' }}>
        {detail}
      </span>
    </>
  )
  if (!url)
    return (
      <div class="tree-link" data-testid={testId}>
        {inner}
      </div>
    )
  return (
    <button type="button" class="link row tree-link" aria-label={title} title={detail ? `${title}: ${detail}` : title} data-testid={testId} onClick={() => openLink(url)}>
      {inner}
      <span class="sub" aria-hidden="true" style={{ fontSize: 'var(--text-sm)' }}>
        ↗
      </span>
    </button>
  )
}

function Stop({ m, owner }: { m: { key: string; description: string }; owner: string }) {
  return (
    <button type="button" class="icon-btn tree-stop" aria-label={`Stop monitor ${m.description}`} title="Stop monitor" onClick={() => void stopMonitor(m, owner)}>
      <Icon d={ICON.close} size={12} width={2} />
    </button>
  )
}

function MemberRow({ m, isHere }: { m: Member; isHere: boolean }) {
  const { agent, glyph, color, text, isUrgent } = useMemberState()(m)
  const watch = m.part === 'watcher' && agent ? watchOf(agent) : undefined
  return (
    <div class="tree-member" data-member={m.id}>
      <button type="button" class={`link row ${isHere ? 'sel' : ''}`} aria-current={isHere ? 'page' : undefined} title={m.title} onClick={() => openSession(m.id, agent)}>
        <span aria-hidden="true" class="tree-glyph" style={{ color }}>
          {glyph}
        </span>
        <span class="ellipsis grow" style={{ fontWeight: 600 }}>
          {memberLabel(m)}
        </span>
        <span style={{ fontSize: 'var(--text-sm)', whiteSpace: 'nowrap', color: isUrgent ? 'var(--warn)' : 'var(--sub)' }}>{text}</span>
      </button>
      {watch && agent && <Stop m={watch} owner={nameOf(agent)} />}
    </div>
  )
}

function PrTree({ node: { family: f, agents }, id, facts }: { node: PrNode; id: string; facts: Facts | null }) {
  const word = refWord(f.ref)
  const st = f.state === 'unknown' ? null : PR_STATE[f.state]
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
          st && (
            <span class="pill" style={{ flexShrink: 0, background: st.wash, color: st.color }}>
              {st.name}
            </span>
          )
        }
      />
      {(rest || agents.length > 0) && (
        <div class="tree-kids">
          {rest && facts && (
            <div class="tree-facts" data-testid="pr-facts">
              <span style={{ color: facts.checks.color }}>{facts.checks.text}</span>
              <span class="sub">
                {rest.map((l, i) => (
                  <span key={l.text} style={{ color: l.color }}>
                    {i > 0 && ' · '}
                    {l.text}
                  </span>
                ))}
              </span>
            </div>
          )}
          {agents.map(m => (
            <div key={m.id} class="tree-kid">
              <MemberRow m={m} isHere={m.id === id} />
            </div>
          ))}
        </div>
      )}
    </>
  )
}

export function WorkTree({ id, agent, tickets, prs }: { id: string; agent?: Agent; tickets: readonly string[]; prs: readonly AgentPr[] }) {
  const { snapshot } = useLive()
  const facts = useFacts()
  const ticketOf = useTicketOf()
  const board = useApi<{ tickets?: { key: string; title: string }[] }>('/v1/tickets').data?.tickets
  const tree = treeOf(id, { tickets, prs }, snapshot?.families ?? [], snapshot?.agents ?? [])
  const isWatcher = [...tree.prs, ...tree.tickets.flatMap(t => t.prs)].some(n => n.agents.some(m => m.id === id && m.part === 'watcher'))
  const shown = agent && isWatcher ? watchOf(agent)?.key : undefined
  const others = agent ? liveMonitors(agent).filter(m => m.key !== shown) : []
  if (!tree.tickets.length && !tree.prs.length && !others.length) return null
  const branch = (node: PrNode) => <PrTree node={node} id={id} facts={facts(node.family.url)?.facts ?? null} />
  return (
    <section aria-label="Work" class="tree">
      <h2 class="sub side-label">WORK</h2>
      {tree.tickets.map(t => (
        <div key={t.key}>
          <LinkRow icon={ICON.tickets} name={t.key} detail={board?.find(b => b.key === t.key)?.title ?? ''} title={`Open ${t.key} in Jira`} testId="session-ticket" url={linkOf(ticketOf(t.key))} />
          <div class="tree-kids">
            {t.agents.map(m => (
              <div key={m.id} class="tree-kid">
                <MemberRow m={m} isHere={m.id === id} />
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
      {agent &&
        others.map(m => (
          <div key={m.key} class="tree-member" data-own-monitor={m.key}>
            <span class="tree-own" title={m.description}>
              <span aria-hidden="true" class="tree-glyph" style={{ color: STATE_COLOR[m.state] }}>
                {STATE_GLYPH[m.state]}
              </span>
              <span class="ellipsis grow">{m.description}</span>
              <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
                {m.state === MonitorState.Action ? 'needs you' : m.state}
              </span>
            </span>
            <Stop m={m} owner={nameOf(agent)} />
          </div>
        ))}
    </section>
  )
}

const linkOf = ([t]: TicketOf[]): string | null => t?.url ?? null

export function OpenIn({ folder, terminal }: { folder: string | null; terminal?: { title?: string; onClick: () => void } }) {
  if (!folder && !terminal) return null
  const button = (icon: string, label: string, name: string, onClick: () => void, title = name) => (
    <button type="button" class="b b-line" aria-label={name} title={title} onClick={onClick}>
      <Icon d={icon} size={13} width={2} color="var(--sub)" />
      {label}
    </button>
  )
  return (
    <section aria-label="Open in" class="open-in">
      {folder && button(ICON.code, 'Editor', 'Open in editor', () => void D().open.editor(folder).then(opened))}
      {folder && button(ICON.folder, 'Folder', 'Open folder', () => void D().open.path(folder).then(opened))}
      {terminal && button(ICON.terminal, 'Terminal', 'Show in terminal', terminal.onClick, terminal.title)}
    </section>
  )
}
