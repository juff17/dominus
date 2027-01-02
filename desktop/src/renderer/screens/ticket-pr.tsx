import { RefWord, refWord } from '../../../../backend/core/pr-label.ts'
import { type AgoOf, type Agent, D, Screen, State, asking, currentNav, go, openAgent, opened, useAges, whenListed } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { Badge, MarkedState } from '../parts.tsx'
import { STATE, Tone } from '../states.ts'
import { ICON, Icon } from '../icons.tsx'
import type { Role } from './ticket-model.ts'
import type { TicketPr } from '../../../../backend/services/tickets/api.ts'
import { type Ended, type Line, MONITOR_NAME, PrState, approvals, branchText, checksText, endedLine, lastEnded, prLine } from './ticket-trail.ts'
import { Button } from '../button.tsx'

type Shown = { priority?: string; priorityIcon?: string; pr?: TicketPr | null; ended?: Partial<Record<Role, Ended>> }

function statusLine(t: Shown, role: Role | undefined, a: Agent | undefined, ago: AgoOf): Line {
  const agentLine = (r: Role, x: Agent): Line => ({ text: `${STATE[x.state].glyph} ${STATE[x.state].name}`, tone: STATE[x.state].tone, role: r })
  if (role && a && (a.state === State.Needs || a.state === State.Working)) return agentLine(role, a)
  if (t.pr) return prLine(t.pr)
  if (role && a) return agentLine(role, a)
  const ended = lastEnded(t.ended ?? {})
  if (ended) return endedLine(ended[0], ended[1], ago)
  return { text: t.priority ?? '', tone: Tone.Quiet, icon: t.priorityIcon }
}

export function useStatusLine(t: Shown, role: Role | undefined, a: Agent | undefined): Line {
  const text = useAges(ago => statusLine(t, role, a, ago).text)
  return { ...statusLine(t, role, a, () => ''), text }
}

export function endedText(e: Ended, ago: AgoOf): string {
  const how = { finished: 'Finished', closed: 'Closed', failed: 'Failed' }[e.how]
  return [how, e.at ? `${ago(e.at)} ago` : '', e.branch ? `⑂ ${e.branch}` : ''].filter(Boolean).join(' · ')
}

export async function reopenAgent(key: string, role: Role): Promise<boolean> {
  const res = await actOn('POST /v1/tickets/{ticketKey}/agents/{role}/reopen', { ticketKey: key, role })
  const jobId = res.isOk ? res.body.jobId : undefined
  if (!jobId) return res.isOk
  const from = currentNav().route
  whenListed(a => a.jobId === jobId, () => currentNav().route === from, a => {
    if (!asking()) void openAgent(a)
  })
  return true
}

export const PR_STATE: Record<TicketPr['state'] | 'draft', { tone: Tone; name: string }> = {
  open: { tone: Tone.Ok, name: 'Open' },
  draft: { tone: Tone.Quiet, name: 'Draft' },
  merged: { tone: Tone.Merged, name: 'Merged' },
  closed: { tone: Tone.Quiet, name: 'Closed' },
}

export function PrSection({ pr }: { pr: TicketPr }) {
  const st = PR_STATE[pr.state === PrState.Open && pr.isDraft ? 'draft' : pr.state]
  const name = refWord(pr.ref) === RefWord.Mr ? 'Merge request' : 'Pull request'
  const rows: [string, Line][] = []
  if (pr.isLive && pr.pipeline) rows.push(['Checks', checksText(pr.pipeline)])
  if (pr.isLive && pr.reviews) rows.push(['Reviews', { text: [pr.reviews.changes ? 'changes asked' : approvals(pr.reviews), pr.reviews.approvedBy.join(', ')].filter(Boolean).join(' · '), tone: pr.reviews.changes ? Tone.Warn : Tone.Quiet }])
  if (pr.isLive) rows.push(['Branch', branchText(pr)])
  return (
    <section aria-label={name}>
      <h3 class="sect">{name}</h3>
      <div data-pr={pr.state} class="card lifted">
        <div class="ticket-row">
          <Badge isSmall tone={st.tone}>{st.name}</Badge>
          <span class="mono ellipsis grow ticket-pr-ref" title={pr.title}>
            {pr.repo}
            {pr.ref}
          </span>
          <Button size="small" onClick={() => void D().open.url(pr.url).then(opened)}>
            Open {refWord(pr.ref)}
            <Icon d={ICON.external} size={12} width={2.2} />
          </Button>
        </div>
        {(rows.length > 0 || pr.monitors.length > 0) && (
          <dl class="facts">
            {rows.map(([label, l]) => (
              <div key={label} data-pr-row={label}>
                <dt class="sub">{label}</dt>
                <dd class="ellipsis in-tone" data-tone={l.tone} title={l.text}>
                  <MarkedState>{l.text}</MarkedState>
                </dd>
              </div>
            ))}
            {pr.monitors.length > 0 && (
              <div data-pr-row="Monitors">
                <dt class="sub">Monitors</dt>
                <dd class="ticket-monitors">
                  {pr.monitors.map(m => (
                    <button key={m.key} type="button" class={`text-link${m.state === 'action' ? ' in-tone' : ''}`} data-tone={m.state === 'action' ? Tone.Warn : undefined} onClick={() => go({ screen: Screen.Monitors, tab: 'running', id: m.key })}>
                      {MONITOR_NAME[m.kind] ?? 'Monitor'}
                    </button>
                  ))}
                </dd>
              </div>
            )}
          </dl>
        )}
      </div>
    </section>
  )
}
