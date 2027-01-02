import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { hooked, isHooked } from '../../agents/coders/hooked.ts'
import { rec, str } from '../../core/json.ts'

const ASK_AGAIN_MS = 500

export type Turn = { id: string; command: string; cwd: string }
type Asked = Omit<Turn, 'id'>

export function askedOf(coder: string | undefined, event: Record<string, unknown>): Asked {
  const tool = isHooked(coder) ? hooked(coder).toolOf(event) : { input: rec(event.tool_input), cwd: str(event.cwd) }
  return { command: str(tool?.input.command), cwd: tool?.cwd ?? '' }
}

type World = { ask: (turn: Turn) => Promise<boolean>; now?: () => number; mostMs: number }

export async function waitTurn(asked: Asked, { ask, now = Date.now, mostMs }: World): Promise<void> {
  if (!asked.command) return
  const id = randomUUID()
  const end = now() + mostMs
  while (!(await ask({ id, ...asked })) && now() < end) await sleep(ASK_AGAIN_MS)
}
