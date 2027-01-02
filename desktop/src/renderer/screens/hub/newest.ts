import type { Diagram, DiagramSession } from '../../../../../backend/services/workspace/diagrams/api.ts'

type Drawing = { session: DiagramSession; d: Diagram }
const timeOf = (x: Drawing): number => x.d.at ?? 0

export function newestDrawing(sessions: readonly DiagramSession[]): Drawing | undefined {
  const lasts = sessions.flatMap((session): Drawing[] => {
    const d = session.diagrams.at(-1)
    return d ? [{ session, d }] : []
  })
  return lasts.reduce<Drawing | undefined>((best, x) => (best && timeOf(best) >= timeOf(x) ? best : x), undefined)
}
