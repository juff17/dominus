import { type Note, type ProposalSummary, Screen, act, ago, enc, go, openAgent, useLive, useNav, usePinned, useSetting } from '../api.ts'
import { plainText } from '../markdown.ts'
import { GlyphBox } from '../parts.tsx'
import { Tone } from '../states.ts'
import { ICON } from '../icons.tsx'
import { Empty } from '../ui.tsx'
import { groupWork, orderOf } from '../worknames.ts'
import { ApprovalHistory, ApprovalsHead, ApprovalsTab } from './approval-history.tsx'
import { HANDED, lookOfApproval } from './approval-look.ts'
import { IconBox, RowText } from './approval-parts.tsx'
import { UnderWay } from './approvals-scheduled.tsx'
import { Detail } from './approvals.tsx'
import { NOTE_ID, NoteDetail } from './notedetail.tsx'

export function Approvals() {
  const { route } = useNav()
  return route.tab === ApprovalsTab.History ? <ApprovalHistory /> : <Waiting />
}

function Waiting() {
  const { snapshot } = useLive()
  const list = (snapshot?.proposals ?? []).filter(p => p.isOnApprovals)
  const handed = snapshot?.handed ?? []
  const notes = snapshot?.notes ?? []
  const { route } = useNav()
  const chosen = usePinned(list, 'id')
  const order = orderOf(useSetting('approvals.groupBy'))
  const groups = groupWork(list, order)
  const named = route.id?.startsWith(NOTE_ID) ? route.id.slice(NOTE_ID.length) : null
  const note = named !== null ? notes.find(n => n.file === named) : chosen === null ? notes[0] : undefined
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
        {handed.length > 0 && (
          <div data-testid="handed" class="ap-group">
            <span class="side-label">Handed back · its session does it now</span>
            {handed.map(p => {
              const agent = agentOf(p.agentId)
              return (
                <UnderWay
                  key={p.id}
                  box={<GlyphBox look={HANDED} />}
                  title={p.title}
                  message={p.result?.message || 'approved, waiting on its session'}
                  action={agent ? 'Go to session' : 'Dismiss'}
                  onClick={() => void (agent ? openAgent(agent) : act('DELETE', `/v1/proposals/${enc(p.id)}`))}
                />
              )
            })}
          </div>
        )}
      </aside>
      {named !== null ? (
        note ? (
          <NoteDetail key={note.file} note={note} notes={notes} />
        ) : (
          <Empty>That note was dismissed. Pick another on the left.</Empty>
        )
      ) : chosen ? (
        <Detail key={chosen.id} id={chosen.id} list={list} />
      ) : chosen === undefined && list.length ? (
        <Empty>That one was settled or dismissed. Pick another on the left.</Empty>
      ) : note ? (
        <NoteDetail key={note.file} note={note} notes={notes} />
      ) : (
        <Empty>When an agent proposes a push, a reply or a job, it waits here.</Empty>
      )}
    </div>
  )
}

function ProposalRow({ p, isOn }: { p: ProposalSummary; isOn: boolean }) {
  const isFailed = p.status === 'failed'
  const top = p.headline ? [p.headline.action, p.headline.detail].filter(Boolean).join(' · ') : p.title
  const sub = isFailed ? (p.result?.message ?? 'failed') : p.isRunning ? 'running…' : [p.work.agent, p.kind].filter(Boolean).join(' · ')
  return (
    <button type="button" class={`link side-row ap-row${isOn ? ' sel' : ''}`} data-proposal={p.id} aria-current={isOn ? 'page' : undefined} onClick={() => go({ screen: Screen.Approvals, id: p.id })}>
      <GlyphBox look={lookOfApproval(p)} />
      <RowText top={top} title={p.title} sub={sub} isFailed={isFailed} />
      <span class="age">{ago(p.at)}</span>
    </button>
  )
}

function NoteRow({ n, from, isOn }: { n: Note; from?: string; isOn: boolean }) {
  return (
    <button type="button" class={`link side-row ap-row${isOn ? ' sel' : ''}`} data-note={n.file} aria-current={isOn ? 'page' : undefined} onClick={() => go({ screen: Screen.Approvals, id: `${NOTE_ID}${n.file}` })}>
      <IconBox icon={ICON.note} tone={Tone.Note} />
      <RowText top={plainText(n.message)} sub={[n.title, from].filter(Boolean).join(' · ')} isTall />
      <span class="age">{ago(n.at)}</span>
    </button>
  )
}
