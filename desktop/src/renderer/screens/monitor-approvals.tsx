import { memo } from 'preact/compat'
import { type Agent, type ProposalSummary, Screen, currentNav, go, isStillFree, useOnce } from '../api.ts'
import { useSteady } from '../effects.ts'
import { actOn } from '../endpoints.ts'
import { GlyphBox, RowBox } from '../parts.tsx'
import { ICON, Icon } from '../icons.tsx'
import { VERB, forgetTyped, lookOfApproval, typedInto } from './approval-look.ts'
import { RowText } from './approval-parts.tsx'
import { onFirstClick, sendApproval } from './approval-send.ts'
import { Detail } from './approvals.tsx'
import { type Waiting, approvalKey, isQuick, nextAfter, rowText } from './monitor-approvals-model.ts'
import { type Running, lastLine } from './running-model.ts'
import { Button, IconButton } from '../button.tsx'

const show = (id: string) => void go({ screen: Screen.Monitors, tab: 'running', id })
const isShown = (id: string): boolean => currentNav().route.screen === Screen.Monitors && currentNav().route.id === approvalKey(id)

export function ApprovalRows({ waits, list, at }: { waits: ProposalSummary[]; list: Waiting[]; at?: string }) {
  const listed = useSteady(() => list)
  return (
    <>
      {waits.map(p => (
        <ApprovalRow key={p.id} p={p} isAt={approvalKey(p.id) === at} listed={listed} />
      ))}
    </>
  )
}

const ApprovalRow = memo(({ p, isAt, listed }: { p: ProposalSummary; isAt: boolean; listed: () => Waiting[] }) => {
  const [busy, once] = useOnce()
  const { top, sub, isFailed } = rowText(p)
  const isOff = busy || p.isRunning
  const no = isFailed ? 'Dismiss' : 'Reject'
  const yes = isFailed ? 'Try again' : (VERB[p.kind] ?? 'Approve')
  const moveOnFrom = (list: Waiting[]) => () => {
    const after = isShown(p.id) && nextAfter(list, p.id, isStillFree)
    if (after) show(after)
  }
  const at = { proposalId: p.id }
  const approve = () => {
    const moveOn = moveOnFrom(listed())
    if (sendApproval(p, { always: false, ...typedInto(p.id) }, moveOn)) moveOn()
  }
  const reject = async () => {
    const moveOn = moveOnFrom(listed())
    const res = await once(() => (isFailed ? actOn('DELETE /v1/proposals/{proposalId}', at) : actOn('POST /v1/proposals/{proposalId}/reject', at)))
    if (!res?.isOk) return
    forgetTyped(p.id)
    moveOn()
  }
  return (
    <RowBox class="run-ask" isOn={isAt} data-ask={p.id}>
      <button type="button" class="link run-ask-open" aria-current={isAt ? 'page' : undefined} title={[top, sub].join('\n')} onClick={() => show(approvalKey(p.id))}>
        <GlyphBox look={lookOfApproval(p)} />
        <RowText top={top} sub={sub} isFailed={isFailed} isRunning={p.isRunning} />
      </button>
      {isQuick(p) ? (
        <>
          <IconButton icon={ICON.close} isSmall isStop label={`${no}: ${top}`} title={no} disabled={isOff} onClick={onFirstClick(() => void reject())} />
          <IconButton icon={ICON.check} isSmall class="run-ask-yes" label={`${yes}: ${top}`} title={yes} disabled={isOff} onClick={onFirstClick(approve)} />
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
})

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
