import { memo } from 'preact/compat'
import { type Note, type ProposalSummary, Screen, go, openAgent, useLive, useNav, usePinned, useSetting } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { plainText } from '../markdown.ts'
import { Ago, GlyphBox, Row } from '../parts.tsx'
import { Tone } from '../states.ts'
import { ICON } from '../icons.tsx'
import { Empty } from '../ui.tsx'
import { groupWork, orderOf } from '../worknames.ts'
import { ApprovalHistory, ApprovalsHead, ApprovalsTab } from './approval-history.tsx'
import { HANDED, aboutOf, actionLine, doingOf, handedGroups, hasFailed, isOffItsWork, lookOfApproval, rowTop } from './approval-look.ts'
import { IconBox, RowText } from './approval-parts.tsx'
import { UnderWay } from './approvals-scheduled.tsx'
import { Detail } from './approvals.tsx'
import { NOTE_ID, NoteDetail } from './notedetail.tsx'

export function Approvals() {
  const { route } = useNav()
  return route.tab === ApprovalsTab.History ? <ApprovalHistory /> : <Waiting />
}

const noteId = (n: Note): string => `${NOTE_ID}${n.file}`

function Waiting() {
  const { snapshot } = useLive()
  const list = (snapshot?.proposals ?? []).filter(p => p.isOnApprovals)
  const handed = snapshot?.handed ?? []
  const notes = snapshot?.notes ?? []
  const { route } = useNav()
  const free = usePinned([...list.filter(p => !p.isRunning), ...notes.map(n => ({ id: noteId(n) }))], 'id')
  const at = route.id ?? free?.id
  const chosen = list.find(p => p.id === at)
  const note = notes.find(n => noteId(n) === at)
  const order = orderOf(useSetting('approvals.groupBy'))
  const groups = groupWork(list, order)
  const agentOf = (id: string | null) => snapshot?.agents.find(a => a.id === id)
  return (
    <div class="page">
      <aside class="side ap-side" aria-label="Waiting for you">
        <ApprovalsHead tab={ApprovalsTab.Waiting}>Nothing runs under your name until you approve it here.</ApprovalsHead>
        {groups.map(g => (
          <div key={g.repo} data-repo={g.repo} class="ap-group">
            <span class="side-label ellipsis">{g.repo || 'Other'}</span>
            {g.items.map(item => (
              <div key={item.key} data-work={item.key} class="ap-work">
                {item.name && (
                  <b class="ellipsis" title={item.name}>
                    {item.name}
                  </b>
                )}
                {item.sub && (
                  <span class="ellipsis sub mono" title={item.sub}>
                    {item.sub}
                  </span>
                )}
                {item.rows.map(p => (
                  <ProposalRow key={p.id} p={p} isOn={p.id === chosen?.id} />
                ))}
              </div>
            ))}
          </div>
        ))}
        {notes.length > 0 && (
          <div data-testid="notes" class="ap-group">
            <span class="side-label">Notes from your agents</span>
            {notes.map(n => (
              <NoteRow key={n.file} n={n} from={agentOf(n.agentId)?.title} isOn={n.file === note?.file} />
            ))}
          </div>
        )}
        {!list.length && !notes.length && <Empty>Nothing is waiting for you.</Empty>}
        {handedGroups(handed).map(({ name, items }) => (
          <div key={name} data-testid="handed" class="ap-group">
            <span class="side-label">Handed back · {name}</span>
            {items.map(p => {
              const agent = agentOf(p.agentId)
              const dismiss = () => void actOn('DELETE /v1/proposals/{proposalId}', { proposalId: p.id })
              return (
                <UnderWay
                  key={p.id}
                  box={<GlyphBox look={HANDED} />}
                  title={aboutOf(p)}
                  message={[actionLine(p), p.result?.message].filter(Boolean).join(' · ')}
                  action={agent ? 'Go to session' : 'Dismiss'}
                  onClick={() => (agent ? void openAgent(agent) : dismiss())}
                  dismiss={agent && p.isUntold ? dismiss : undefined}
                />
              )
            })}
          </div>
        ))}
      </aside>
      {chosen ? (
        <Detail key={chosen.id} id={chosen.id} list={list} />
      ) : note ? (
        <NoteDetail key={note.file} note={note} notes={notes} />
      ) : at !== undefined && list.length + notes.length > 0 ? (
        <Empty>{route.id?.startsWith(NOTE_ID) ? 'That note was dismissed.' : 'That one was settled or dismissed.'} Pick another on the left.</Empty>
      ) : list.length > 0 ? (
        <Empty>Nothing else is waiting for you.</Empty>
      ) : (
        <Empty>When an agent proposes a push, a reply or a job, it waits here.</Empty>
      )}
    </div>
  )
}

const ProposalRow = memo(({ p, isOn }: { p: ProposalSummary; isOn: boolean }) => {
  const isFailed = hasFailed(p)
  const sub = isFailed ? (p.result?.message ?? 'failed') : p.isRunning ? doingOf(p) : (isOffItsWork(p) ? [actionLine(p), p.work.agent] : [p.work.agent, p.kind]).filter(Boolean).join(' · ')
  return (
    <Row class="ap-row" isOn={isOn} data-proposal={p.id} onClick={() => go({ screen: Screen.Approvals, id: p.id })}>
      <GlyphBox look={lookOfApproval(p)} />
      <RowText top={rowTop(p)} title={`${aboutOf(p)}\n${actionLine(p)}`} sub={sub} isFailed={isFailed} isRunning={p.isRunning} />
      <span class="age"><Ago at={p.at} /></span>
    </Row>
  )
})

const NoteRow = memo(({ n, from, isOn }: { n: Note; from?: string; isOn: boolean }) => {
  return (
    <Row class="ap-row" isOn={isOn} data-note={n.file} onClick={() => go({ screen: Screen.Approvals, id: noteId(n) })}>
      <IconBox icon={ICON.note} tone={Tone.Note} />
      <RowText top={plainText(n.message)} sub={[n.title, from].filter(Boolean).join(' · ')} isTall />
      <span class="age"><Ago at={n.at} /></span>
    </Row>
  )
})
