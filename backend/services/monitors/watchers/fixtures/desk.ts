import { openEngine } from '../../../approvals/kinds.ts'
import type { Stored } from '../../../approvals/types.ts'
import { fileStore } from '../../../approvals/engine.ts'
import { watched } from '../../../approvals/watched.ts'
import { writeNote } from '../../../workspace/public.ts'
import { readHandoffs } from '../../handoff.ts'
import type { Desk } from '../desk.ts'

export const proposals = (): Stored[] => fileStore().every()

export const localDesk = (): Desk => ({
  outcomes: async (pr, session) => watched().outcomes(pr, session),
  isRetryScheduled: async pr => watched().isRetryScheduled(pr),
  told: async (id, seen) => void watched().told(id, seen),
  withdraw: async w => watched().withdraw(w),
  statusOf: async id => fileStore().load(id)?.status ?? null,
  ask: async (asked, who) => (await openEngine({ postedOn: () => new Set(), treeUsers: () => null }).propose({ kind: 'follow', ...asked }, who)).p.id,
  handoffs: async url => readHandoffs(url),
  note: async (title, message, to, more) => void writeNote(title, message, to, more),
})
