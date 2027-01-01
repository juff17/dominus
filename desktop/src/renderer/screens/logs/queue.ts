import { changes } from '../../effects.ts'
import { MaybeSent } from '../../notsent.ts'
import type { Typer } from '../terminal.tsx'

export type Waiting = { text: string; isSent: boolean }

const queues = new Map<string, readonly Waiting[]>()
const sending = new Set<string>()
export const queueChanges = changes()
export const queueOf = (env: string): readonly Waiting[] => queues.get(env) ?? []
function setQueue(env: string, change: (q: readonly Waiting[]) => readonly Waiting[]): void {
  queues.set(env, change(queueOf(env)))
  queueChanges.tell()
}

export const sendTo = (env: string, text: string, isSent: boolean): void => setQueue(env, q => (q.some(x => x.text === text) ? q : [...q, { text, isSent }]))

export async function sendFirst(env: string, type: Typer, failed: (next: Waiting, err: unknown) => void): Promise<void> {
  const next = queueOf(env)[0]
  if (!next || sending.has(env)) return
  sending.add(env)
  let isOver = true
  try {
    await type(next.text, { isSent: next.isSent })
  } catch (err) {
    isOver = err instanceof MaybeSent
    failed(next, err)
  } finally {
    sending.delete(env)
    setQueue(env, q => q.filter(x => !isOver || x !== next))
  }
}
