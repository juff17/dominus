import { defaultOption, defaultSpan } from '../../../../../backend/services/hub/layout.ts'
import type { Chrome } from './frame.tsx'

export const PeekKind = { Approval: 'approval', Note: 'note', Agent: 'agent', Ticket: 'ticket', Monitor: 'monitor', Watcher: 'watcher', NewMonitor: 'new-monitor', NewWatcher: 'new-watcher', NewTicket: 'new-ticket', Pipeline: 'pipeline' } as const
export type PeekKind = (typeof PeekKind)[keyof typeof PeekKind]
export type Peek = { kind: PeekKind; id: string; ask?: { gate: string } }
export type WidgetProps = { chrome: Chrome; peek: (p: Peek) => void; peeked: Peek | null }

export const optionOf = (c: Chrome): string => c.w.option ?? defaultOption(c.kind)
export const spanOf = (c: Chrome): string => c.w.span ?? defaultSpan(c.kind)
export const isOn = (peeked: Peek | null, kind: PeekKind) => (id: string) => peeked?.kind === kind && peeked.id === id
