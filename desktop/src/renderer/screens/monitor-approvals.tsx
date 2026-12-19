import { type Agent, type ProposalSummary, Screen, act, currentNav, enc, go, useOnce } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'
import { GLYPH, VERB, drafts } from './approval-look.ts'
import { Detail } from './approvals.tsx'
import { type Waiting, approvalKey, isGate, isQuick, nextAfter, rowText } from './monitor-approvals-model.ts'
import { type Running, lastLine } from './running-model.ts'

const show = (id: string) => void go({ screen: Screen.Monitors, tab: 'running', id })
const isShown = (id: string): boolean => currentNav().route.screen === Screen.Monitors && currentNav().route.id === approvalKey(id)

export function ApprovalRows({ waits, list, at }: { waits: ProposalSummary[]; list: Waiting[]; at?: string }) {
  return (
    <>
      {waits.map(p => (
        <ApprovalRow key={p.id} p={p} isAt={approvalKey(p.id) === at} after={nextAfter(list, p.id)} />
      ))}
    </>
  )
}

function ApprovalRow({ p, isAt, after }: { p: ProposalSummary; isAt: boolean; after?: string }) {
  const [busy, once] = useOnce()
  const { top, sub, isFailed } = rowText(p)
  const isOff = busy || p.isRunning
  const no = isFailed ? 'Dismiss' : 'Reject'
  const yes = isFailed ? 'Try again' : (VERB[p.kind] ?? 'Approve')
  const settle = async (send: () => Promise<{ isOk: boolean }>) => {
    const res = await once(send)
    if (!res?.isOk) return
    drafts.delete(p.id)
    if (isShown(p.id) && after) show(after)
  }
  const path = `/v1/proposals/${enc(p.id)}`
  const draft = drafts.get(p.id)
  const approve = () => settle(() => act('POST', `${path}/approve`, { always: false, ...(draft === undefined ? {} : { body: draft }) }))
  const reject = () => settle(() => (isFailed ? act('DELETE', path) : act('POST', `${path}/reject`)))
  return (
    <div class={`row run-ask ${isAt ? 'sel' : ''}`} data-ask={p.id}>
      <button type="button" class="link run-ask-open" aria-current={isAt ? 'page' : undefined} title={[top, sub].join('\n')} onClick={() => show(approvalKey(p.id))}>
        <span class="glyph-box" aria-hidden="true" style={{ background: isFailed ? 'rgba(242, 100, 126, 0.14)' : 'rgba(255, 160, 77, 0.14)', color: isFailed ? 'var(--red)' : 'var(--peach)' }}>
          {isFailed ? '✗' : (GLYPH[p.kind] ?? '▲')}
        </span>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <span class="ellipsis" style={{ fontWeight: 600 }}>
            {top}
          </span>
          <span class="ellipsis sub" style={{ fontSize: 11.5, lineHeight: '16px', color: isFailed ? 'var(--red)' : undefined }}>
            {sub}
          </span>
        </span>
      </button>
      {isGate(p) ? (
        <>
          <button type="button" class="b b-line" disabled={isOff} onClick={() => void reject()}>
            {isFailed ? 'Dismiss' : 'Skip'}
          </button>
          <button type="button" class="b b-peach" disabled={isOff} onClick={() => void approve()}>
            {isFailed ? 'Try again' : p.kind === 'deploy' ? 'Approve' : 'Run'}
          </button>
        </>
      ) : isQuick(p) ? (
        <>
          <button type="button" class="icon-btn run-ask-no" aria-label={`${no}: ${top}`} title={no} disabled={isOff} onClick={() => void reject()}>
            <Icon d={ICON.close} size={13} width={2.2} />
          </button>
          <button type="button" class="icon-btn run-ask-yes" aria-label={`${yes}: ${top}`} title={yes} disabled={isOff} onClick={() => void approve()}>
            <Icon d={ICON.check} size={13} width={2.4} />
          </button>
        </>
      ) : (
        !isAt && (
          <button type="button" class="b b-accent" aria-label={`Review: ${top}`} onClick={() => show(approvalKey(p.id))}>
            Review
          </button>
        )
      )}
    </div>
  )
}

export function ApprovalPane({ at, list, agent }: { at: Waiting; list: Waiting[]; agent?: Agent }) {
  const { row, p } = at
  return (
    <div class="run-approval">
      <div class="run-approval-box">
        <Detail key={p.id} id={p.id} list={list.map(x => x.p)} isShown={isShown} step={to => show(to ? approvalKey(to) : row.key)} />
      </div>
      <Folded name="Events" text={lastLine(row)} row={row} />
      <Folded name="Chat" text={agent?.last?.text ?? ''} row={row} />
    </div>
  )
}

function Folded({ name, text, row }: { name: string; text: string; row: Running }) {
  if (!text) return null
  return (
    <button type="button" class="split-fold" aria-label={`Show ${name}`} onClick={() => show(row.key)}>
      <b>{name}</b>
      <span class="ellipsis grow sub">{text}</span>
      <Icon d={ICON.up} size={13} width={2.2} color="var(--subtext0)" />
    </button>
  )
}
