import { type ProposalSummary, type Result, Screen, beginSend, endSend, forgetToast, go, say } from '../api.ts'
import { actTelling } from '../endpoints.ts'
import { forgetTyped, nameOfApproval } from './approval-look.ts'
import { approvalKey } from './monitor-approvals-model.ts'

export const openApproval = (p: Pick<ProposalSummary, 'id' | 'isOnApprovals'>): void => void go(p.isOnApprovals ? { screen: Screen.Approvals, id: p.id } : { screen: Screen.Monitors, tab: 'running', id: approvalKey(p.id) })

const isRepeatOf = (e: MouseEvent): boolean => e.detail > 1
export const onFirstClick = (run: () => void) => (e: MouseEvent) => {
  if (!isRepeatOf(e)) run()
}

type Body = Parameters<typeof actTelling<'POST /v1/proposals/{proposalId}/approve'>>[3]
export function sendApproval(p: ProposalSummary, body: Body, onSent: () => void): boolean {
  if (!beginSend(p.id)) return false
  forgetToast(p.id)
  const tell = ({ isOk, message }: Result, status?: number) => {
    if (isOk) return say({ isOk, message })
    const why = status === 0 ? `${message}. It may have gone out before that, so check first` : message
    say({ isOk, message: `${nameOfApproval(p)} failed: ${why}`, about: p.id, action: { name: 'Show it', run: () => openApproval(p) } })
  }
  void actTelling(tell, 'POST /v1/proposals/{proposalId}/approve', { proposalId: p.id }, body)
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      tell({ isOk: false, message }, 0)
      return { isOk: false }
    })
    .then(({ isOk }) => {
      if (isOk) forgetTyped(p.id)
      endSend(p.id, isOk)
      if (isOk) onSent()
    })
  return true
}
