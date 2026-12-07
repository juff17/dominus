// How full an agent's context is. The transcript gives the tokens a turn read
// (an agent's ctx) and the model's id, but not the model's window, so the
// window comes from the id (models.ts), as Claude Code's own
// used_percentage does.

import { contextWindow } from './models.ts'

// The share of the window in use, 0 to 100.
export function contextPct(tokens: number, model: string): number {
  return Math.min(100, Math.max(0, (tokens / contextWindow(model)) * 100))
}
