import { type Agent, type ProposalSummary, Screen, currentNav, go, useOnce } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { GlyphBox, RowBox } from '../parts.tsx'
import { ICON, Icon } from '../icons.tsx'
import { VERB, forgetTyped, lookOfApproval, typedInto } from './approval-look.ts'
import { RowText } from './approval-parts.tsx'
import { Detail } from './approvals.tsx'
import { type Waiting, approvalKey, isQuick, nextAfter, rowText } from './monitor-approvals-model.ts'
import { type Running, lastLine } from './running-model.ts'
import { Button, IconButton } from '../button.tsx'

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
    forgetTyped(p.id)
    if (isShown(p.id) && after) show(after)
  }
  const at = { proposalId: p.id }
  const approve = () => settle(() => actOn('POST /v1/proposals/{proposalId}/approve', at, { always: false, ...typedInto(p.id) }))
  const reject = () => settle(() => (isFailed ? actOn('DELETE /v1/proposals/{proposalId}', at) : actOn('POST /v1/proposals/{proposalId}/reject', at)))
  return (
    <RowBox class="run-ask" isOn={isAt} data-ask={p.id}>
      <button type="button" class="link run-ask-open" aria-current={isAt ? 'page' : undefined} title={[top, sub].join('\n')} onClick={() => show(approvalKey(p.id))}>
        <GlyphBox look={lookOfApproval(p)} />
        <RowText top={top} sub={sub} isFailed={isFailed} />
      </button>
      {isQuick(p) ? (
        <>
          <IconButton icon={ICON.close} isSmall isStop label={`${no}: ${top}`} title={no} disabled={isOff} onClick={() => void reject()} />
          <IconButton icon={ICON.check} isSmall class="run-ask-yes" label={`${yes}: ${top}`} title={yes} disabled={isOff} onClick={() => void approve()} />
        </>
      ) : (
        !isAt && (
          <Button size="small" aria-label={`Review: ${top}`} onClick={() => show(approvalKey(p.id))}>
            Review
          </Button>
        )
      )}
    </RowBox>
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
      <Icon d={ICON.up} size={13} width={2.2} />
    </button>
  )
}
