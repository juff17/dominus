import { type ProposalSummary, type Reply, type Result, Screen, beginSend, endSend, forgetToast, go, say } from '../api.ts'
import { actTelling } from '../endpoints.ts'
import { forgetTyped, nameOfApproval } from './approval-look.ts'
import { approvalKey } from './monitor-approvals-model.ts'

export const openApproval = (p: Pick<ProposalSummary, 'id' | 'isOnApprovals'>): void => void go(p.isOnApprovals ? { screen: Screen.Approvals, id: p.id } : { screen: Screen.Monitors, tab: 'running', id: approvalKey(p.id) })

const isRepeat = (e: MouseEvent): boolean => e.detail > 1
function dropRepeat(e: MouseEvent): void {
  if (!isRepeat(e)) {
    window.removeEventListener('click', dropRepeat, true)
    return
  }
  e.preventDefault()
  e.stopImmediatePropagation()
}
const dropRepeats = (): void => window.addEventListener('click', dropRepeat, true)

export const onFirstClick = (run: () => void) => (e: MouseEvent) => {
  if (isRepeat(e)) return
  dropRepeats()
  run()
}

type Body = Parameters<typeof actTelling<'POST /v1/proposals/{proposalId}/approve'>>[3]
export function sendApproval(p: ProposalSummary, body: Body, onSent: () => void): boolean {
  if (!beginSend(p.id)) return false
  dropRepeats()
  forgetToast(p.id)
  let isSentElsewhere = false
  const tell = ({ isOk, message }: Result, { status, body: said }: Pick<Reply, 'status' | 'body'>) => {
    if (isOk) return say({ isOk, message })
    isSentElsewhere = status === 409 && (said as { type?: unknown } | null)?.type === 'running'
    if (isSentElsewhere) return say({ isOk: true, message: `${nameOfApproval(p)} is already being sent` })
    const why = status === 0 ? `${message}. It may have gone out before that, so check first` : message
    say({ isOk, message: `${nameOfApproval(p)} failed: ${why}`, about: p.id, action: { name: 'Show it', run: () => openApproval(p) } })
  }
  void actTelling(tell, 'POST /v1/proposals/{proposalId}/approve', { proposalId: p.id }, body)
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      tell({ isOk: false, message }, { status: 0, body: null })
      return { isOk: false }
    })
    .then(({ isOk }) => {
      if (isOk) forgetTyped(p.id)
      endSend(p.id, isOk || isSentElsewhere)
      if (isOk) onSent()
    })
  return true
}
