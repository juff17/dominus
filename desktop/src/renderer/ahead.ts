import { D, currentLive, readAhead } from './api.ts'
import { Kind, drawSource, loadMermaid } from './drawing.ts'
import { type Got, urlOf } from './endpoints.ts'
import { quiet } from './quiet.ts'

const SMALL = 'flowchart TD\nA-->B'

export async function diagramsAhead(): Promise<void> {
  await quiet()
  if (!currentLive().isUp) return diagramsAhead()
  const { status, body } = await readAhead<Got<'GET /v1/diagrams'>>(urlOf('GET /v1/diagrams'))
  if (status !== 200 || !body.sessions.some(s => s.diagrams.some(d => d.kind === Kind.Mermaid))) return
  try {
    await quiet()
    await loadMermaid()
    await quiet()
    await drawSource(Kind.Mermaid, SMALL)
  } catch (err) {
    D().diagrams.notReady(err instanceof Error ? err.message : String(err))
  }
}
