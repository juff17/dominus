import { useNav } from '../api.ts'
import { ApprovalHistory } from './approval-history.tsx'
import { Waiting } from './approvals.tsx'

export function Approvals() {
  const { route } = useNav()
  return route.tab === 'history' ? <ApprovalHistory /> : <Waiting />
}
