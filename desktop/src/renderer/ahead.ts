import { D, readAhead } from './api.ts'
import { Kind, drawSource, loadMermaid } from './drawing.ts'
import { type Got, urlOf } from './endpoints.ts'

const SMALL = 'flowchart TD\nA-->B'
const MEANT_MS = 80

let isBegun = false
async function diagramsAhead(): Promise<void> {
  if (isBegun) return
  isBegun = true
  try {
    const { status, body } = await readAhead<Got<'GET /v1/diagrams'>>(urlOf('GET /v1/diagrams'))
    isBegun = status === 200 && body.sessions.some(s => s.diagrams.some(d => d.kind === Kind.Mermaid))
    if (!isBegun) return
    await loadMermaid()
    await drawSource(Kind.Mermaid, SMALL)
  } catch (err) {
    isBegun = false
    D().diagrams.notReady(err instanceof Error ? err.message : String(err))
  }
}

export type Going = { onPointerEnter: () => void; onPointerLeave: () => void; onFocus: () => void; onBlur: () => void }

function goingFor(run: () => void): Going {
  let timer: ReturnType<typeof setTimeout> | undefined
  const left = () => clearTimeout(timer)
  const came = () => {
    left()
    timer = setTimeout(run, MEANT_MS)
  }
  return { onPointerEnter: came, onPointerLeave: left, onFocus: came, onBlur: left }
}

export const towardDiagrams = goingFor(() => void diagramsAhead())
