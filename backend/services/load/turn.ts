import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { hooked, isHooked } from '../../agents/coders/hooked.ts'
import { rec, str } from '../../core/json.ts'

const ASK_AGAIN_MS = 500
const NO_ANSWER_MS = 5000

export const Answer = { Yes: 'yes', No: 'no', None: 'none' } as const
export type Answer = (typeof Answer)[keyof typeof Answer]
export const Ended = { Started: 'started', GaveUp: 'gave up', NoAnswer: 'no answer' } as const
export type Ended = (typeof Ended)[keyof typeof Ended]
export type Turn = { id: string; command: string; cwd: string }
type Asked = Omit<Turn, 'id'>

export function askedOf(coder: string | undefined, event: Record<string, unknown>): Asked {
  const tool = isHooked(coder) ? hooked(coder).toolOf(event) : { input: rec(event.tool_input), cwd: str(event.cwd) }
  return { command: str(tool?.input.command), cwd: tool?.cwd ?? '' }
}

type World = { ask: (turn: Turn) => Promise<Answer>; now?: () => number; mostMs: number }

export async function waitTurn(asked: Asked, { ask, now = Date.now, mostMs }: World): Promise<{ id: string; how: Ended; ms: number }> {
  const id = randomUUID()
  const began = now()
  const ended = (how: Ended) => ({ id, how, ms: now() - began })
  let heardAt: number | null = null
  while (asked.command) {
    const answer = await ask({ id, ...asked })
    if (answer === Answer.Yes) break
    if (answer === Answer.No) heardAt = now()
    else if (heardAt === null || now() - heardAt >= NO_ANSWER_MS) return ended(Ended.NoAnswer)
    if (now() - began >= mostMs) return ended(Ended.GaveUp)
    await sleep(ASK_AGAIN_MS)
  }
  return ended(Ended.Started)
}
