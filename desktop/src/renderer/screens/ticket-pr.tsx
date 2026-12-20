import { RefWord, refWord } from '../../../../backend/core/pr-label.ts'
import { type Agent, D, Screen, State, act, ago, asking, call, currentNav, enc, go, openAgent, opened } from '../api.ts'
import { Pill } from '../parts.tsx'
import { type Look, STATE, Tone, lookOf } from '../states.ts'
import { ICON, Icon } from '../ui.tsx'
import type { Role } from './ticket-model.ts'
import { type Ended, type Line, MONITOR_NAME, PrState, type TicketPr, approvals, branchText, checksText, endedLine, lastEnded, prLine } from './ticket-trail.ts'

type Shown = { priority?: string; parent?: string; pr?: TicketPr | null; ended?: Partial<Record<Role, Ended>> }

export function statusLine(t: Shown, lead: readonly [Role, Agent | undefined] | undefined): Line {
  const a = lead?.[1]
  const agentLine = (r: Role, x: Agent): Line => ({ text: `${STATE[x.state].glyph} ${STATE[x.state].name}`, color: STATE[x.state].color, role: r })
  if (lead && a && (a.state === State.Needs || a.state === State.Working)) return agentLine(lead[0], a)
  if (t.pr) return prLine(t.pr)
  if (lead && a) return agentLine(lead[0], a)
  const ended = lastEnded(t.ended ?? {})
  if (ended) return endedLine(ended[0], ended[1], ago)
  return { text: [t.priority, t.parent].filter(Boolean).join(' · '), color: 'var(--sub)' }
}

export function endedText(e: Ended): string {
  const how = { finished: 'Finished', closed: 'Closed', failed: 'Failed' }[e.how]
  return [how, e.at ? `${ago(e.at)} ago` : '', e.branch ? `⑂ ${e.branch}` : ''].filter(Boolean).join(' · ')
}

export async function reopenAgent(key: string, role: Role): Promise<void> {
  const res = await act('POST', `/v1/tickets/${enc(key)}/agents/${role}/reopen`)
  const jobId = res.isOk ? (res.body as { jobId?: string } | null)?.jobId : undefined
  if (!jobId) return
  const from = currentNav().route
  const t0 = Date.now()
  const look = setInterval(async () => {
    const r = await call<{ agents: Agent[] }>('GET', '/v1/agents')
    const found = r.status === 200 ? r.body.agents.find(a => a.jobId === jobId) : undefined
    if (found && currentNav().route === from && !asking()) void openAgent(found)
    if (found || currentNav().route !== from || Date.now() - t0 > 20_000) clearInterval(look)
  }, 700)
}

export const PR_STATE: Record<TicketPr['state'] | 'draft', Look> = {
  open: lookOf('', Tone.Accent, 'Open'),
  draft: lookOf('', Tone.Quiet, 'Draft'),
  merged: lookOf('', Tone.Merged, 'Merged'),
  closed: lookOf('', Tone.Quiet, 'Closed'),
}

export function PrSection({ pr }: { pr: TicketPr }) {
  const st = PR_STATE[pr.state === PrState.Open && pr.isDraft ? 'draft' : pr.state]
  const name = refWord(pr.ref) === RefWord.Mr ? 'Merge request' : 'Pull request'
  const rows: [string, Line][] = []
  if (pr.isLive && pr.pipeline) rows.push(['Checks', checksText(pr.pipeline)])
  if (pr.isLive && pr.reviews) rows.push(['Reviews', { text: [pr.reviews.changes ? 'changes asked' : approvals(pr.reviews), pr.reviews.approvedBy.join(', ')].filter(Boolean).join(' · '), color: pr.reviews.changes ? 'var(--warn)' : 'var(--fg)' }])
  if (pr.isLive) rows.push(['Branch', branchText(pr)])
  return (
    <section aria-label={name}>
      <h3 class="sect">{name}</h3>
      <div data-pr={pr.state} class="card">
        <div class="ticket-row">
          <Pill tone={st.tone}>{st.name}</Pill>
          <span class="mono ellipsis grow ticket-pr-ref" title={pr.title}>
            {pr.repo}
            {pr.ref}
          </span>
          <button type="button" class="b b-line b-small" onClick={() => void D().open.url(pr.url).then(opened)}>
            Open {refWord(pr.ref)}
            <Icon d={ICON.external} size={12} width={2.2} />
          </button>
        </div>
        {(rows.length > 0 || pr.monitors.length > 0) && (
          <dl class="facts">
            {rows.map(([label, l]) => (
              <div key={label} data-pr-row={label}>
                <dt class="sub">{label}</dt>
                <dd class="ellipsis" style={{ color: l.color }} title={l.text}>
                  {l.text}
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
