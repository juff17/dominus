// The colour each todo category and task type is drawn in.

import { P } from '../../tui/palette.ts'

const CATEGORY: Record<string, string> = { bug: P.red, feature: P.blue, 'follow-up': P.mauve, docs: P.rose, question: P.yellow, other: P.sub }
const TYPE: Record<string, string> = { research: P.peach, decide: P.pink, action: P.green, review: P.sapphire, chore: P.overlay2 }

export const colorOf = (name: string): string => CATEGORY[name] ?? P.text
export const typeColorOf = (name: string | null | undefined): string => (name && TYPE[name]) || P.sub
