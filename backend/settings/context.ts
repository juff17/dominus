import { contextWindow } from './models.ts'

export function contextPct(tokens: number, model: string): number {
  return Math.min(100, Math.max(0, (tokens / contextWindow(model)) * 100))
}
