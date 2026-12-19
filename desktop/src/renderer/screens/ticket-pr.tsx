import { RefWord, refWord } from '../../../../backend/core/pr-label.ts'
import { type Agent, D, Screen, State, act, ago, asking, call, currentNav, enc, go, openAgent, opened } from '../api.ts'
import { STATE } from '../ui.tsx'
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
  return { text: [t.priority, t.parent].filter(Boolean).join(' · '), color: 'var(--subtext0)' }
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

export const PR_STATE: Record<TicketPr['state'] | 'draft', { name: string; color: string; wash: string }> = {
  open: { name: 'Open', color: 'var(--patina)', wash: 'rgba(95, 204, 169, 0.14)' },
  draft: { name: 'Draft', color: 'var(--subtext0)', wash: 'var(--surface0)' },
  merged: { name: 'Merged', color: 'var(--mauve)', wash: 'rgba(187, 158, 226, 0.14)' },
  closed: { name: 'Closed', color: 'var(--subtext0)', wash: 'var(--surface0)' },
}

export function PrSection({ pr }: { pr: TicketPr }) {
  const st = PR_STATE[pr.state === PrState.Open && pr.isDraft ? 'draft' : pr.state]
  const rows: [string, Line][] = []
  if (pr.isLive && pr.pipeline) rows.push(['Checks', checksText(pr.pipeline)])
  if (pr.isLive && pr.reviews) rows.push(['Reviews', { text: [pr.reviews.changes ? 'changes asked' : approvals(pr.reviews), pr.reviews.approvedBy.join(', ')].filter(Boolean).join(' · '), color: pr.reviews.changes ? 'var(--peach)' : 'var(--text)' }])
  if (pr.isLive) rows.push(['Branch', branchText(pr)])
  return (
    <section aria-label={refWord(pr.ref) === RefWord.Mr ? 'Merge request' : 'Pull request'} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '18px 18px 0' }}>
      <h3 style={{ fontSize: 13 }}>{refWord(pr.ref) === RefWord.Mr ? 'Merge request' : 'Pull request'}</h3>
      <div data-pr={pr.state} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--base)', border: '1px solid var(--surface0)' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span class="pill" style={{ background: st.wash, color: st.color, fontWeight: 600 }}>
            {st.name}
          </span>
          <span class="mono ellipsis" style={{ fontSize: 12, fontWeight: 600 }}>
            {pr.repo}
            {pr.ref}
          </span>
          <span class="grow" />
          <button type="button" class="b b-line" onClick={() => void D().open.url(pr.url).then(opened)}>
            Open {refWord(pr.ref)} ↗
          </button>
        </span>
        <span style={{ fontWeight: 500 }}>{pr.title}</span>
        {(rows.length > 0 || pr.monitors.length > 0) && (
          <div style={{ display: 'grid', gridTemplateColumns: '72px minmax(0, 1fr)', gap: '6px 10px', fontSize: 12 }}>
            {rows.map(([name, l]) => (
              <div key={name} data-pr-row={name} style={{ display: 'contents' }}>
                <span class="sub">{name}</span>
                <span class="ellipsis" style={{ color: l.color }} title={l.text}>
                  {l.text}
                </span>
              </div>
            ))}
            {pr.monitors.length > 0 && (
              <div data-pr-row="Monitors" style={{ display: 'contents' }}>
                <span class="sub">Monitors</span>
                <span style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px' }}>
                  {pr.monitors.map(m => (
                    <button key={m.key} type="button" class="link" style={{ color: m.state === 'action' ? 'var(--peach)' : 'var(--patina)' }} onClick={() => go({ screen: Screen.Monitors, tab: 'running', id: m.key })}>
                      {MONITOR_NAME[m.kind] ?? 'Monitor'} →
                    </button>
                  ))}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
