import type { EngineInterface } from 'claude-code'

import type { Diagram } from '../types'
import { renderMermaid } from './mermaid'
import { renderSvg } from './svg'

// A PNG the cache lost is drawn again from the source it was made from.
// Layout problems don't stop a redraw: the agent showed it as it is.
export async function ensureRendered($: EngineInterface, diagram: Diagram) {
  const found = await $.fs.stat(diagram.file).catch(() => undefined)
  if (found?.kind === 'file') return diagram
  if (diagram.svg) {
    const redrawn = await renderSvg($, diagram.title, diagram.svg, diagram.id)
    if ('error' in redrawn) throw new Error(redrawn.error)
    return { ...redrawn.diagram, opened: diagram.opened }
  }
  const redrawn = await renderMermaid($, diagram.title, diagram.mermaid, diagram.id)
  if ('error' in redrawn) throw new Error(redrawn.error)
  return { ...redrawn, opened: diagram.opened }
}

export async function removeRender($: EngineInterface, diagram: Diagram) {
  await $.process.run(['rm', '-f', diagram.file, ...(diagram.svg ? [diagram.file.replace(/\.png$/, '.svg')] : [])])
}
