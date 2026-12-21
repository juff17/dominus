import type { EngineInterface, Register } from 'claude-code'

import type { Diagram } from '../types'
import { describe, log } from './log'
import { renderMermaid } from './mermaid'
import { addDiagram, endSession, restore } from './pane'
import { renderSvg } from './svg'

const TOOL = 'mcp__diagram-pane__show'
const SVG_TOOL = 'mcp__diagram-pane__show_svg'

function textIn(call: object, name: string): string {
  const value: unknown = Reflect.get(call, name)
  if (typeof value !== 'string') throw new Error(`${name} is not text`)
  return value
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'show',
      description:
        "Render a Mermaid diagram as an image in the Dominus app's Diagrams. " +
        'Returns the parse error when the source is invalid.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short title shown above the diagram' },
          mermaid: { type: 'string', description: 'Mermaid source, no code fence' },
        },
        required: ['title', 'mermaid'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'show_svg',
      description:
        "Render a hand-drawn SVG diagram (make-diagram's high-quality mode) as an image in the Dominus app's Diagrams. " +
        'It measures the layout first: labels that overlap, sit on a line or cross the edge of a box, and lines ' +
        'through a box, come back as problems and nothing is shown, unless force is true. ' +
        'Returns the error when the SVG is invalid.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short title shown above the diagram' },
          svg: { type: 'string', description: 'One <svg> element with a viewBox: shapes and text only' },
          force: { type: 'boolean', description: 'Show it even with the layout problems the last call listed' },
        },
        required: ['title', 'svg'],
      },
      isDeferred: false,
    })
    const restored = await restore($)
    log($, 'info', 'session started', { surface: e.surface, restored })

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    try {
      await endSession($, e.reason)
    } catch (error) {
      log($, 'error', 'session end failed', { err: describe(error), reason: e.reason })
    }
    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    log($, 'debug', 'session attached', { surface: e.surface, client: e.clientId })
    return next(e)
  })

  on('session.detach', async ($, e, next) => {
    log($, 'debug', 'session detached', { surface: e.surface, client: e.clientId, reason: e.reason })
    return next(e)
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const title = textIn(e, 'title')
    const mermaid = textIn(e, 'mermaid')
    const started = Date.now()
    const diagram = await renderMermaid($, title, mermaid)
    if ('error' in diagram) {
      if (diagram.missing) return { deny: diagram.error }
      log($, 'warn', 'diagram failed', { title, err: diagram.error.split('\n')[0] })
      return { deny: `Mermaid failed to render:\n${diagram.error}` }
    }
    log($, 'info', 'diagram rendered', { title, kind: 'mermaid', width: diagram.width, height: diagram.height, ms: Date.now() - started })

    return { result: await showDiagram($, diagram) }
  }).catch(($, _, next) => {
    log($, 'error', 'show threw', { kind: next.error.kind, err: next.error.message ?? '' })
    return { deny: "diagram-pane: rendering failed; see diagram-pane.log in the hub's logs." }
  })

  on('tool.call', { tool: SVG_TOOL }, async ($, e) => {
    const title = textIn(e, 'title')
    const svg = textIn(e, 'svg')
    const force = 'force' in e && e.force === true
    const started = Date.now()
    const drawn = await renderSvg($, title, svg)
    if ('error' in drawn) {
      if (drawn.missing) return { deny: drawn.error }
      log($, 'warn', 'diagram failed', { title, kind: 'svg', err: drawn.error.split('\n')[0] })
      return { deny: `The SVG failed to render:\n${drawn.error}` }
    }
    const { diagram, problems } = drawn
    if (problems.length && !force) {
      log($, 'info', 'layout problems', { title, n: problems.length, ms: Date.now() - started })
      await $.process.run(['rm', '-f', diagram.file, diagram.file.replace(/\.png$/, '.svg')])
      return {
        deny:
          `Not shown: the layout check found ${problems.length} problem${problems.length === 1 ? '' : 's'} (positions in viewBox units). ` +
          `Fix these and call again; pass force: true only if one is intended.\n- ${problems.join('\n- ')}`,
      }
    }
    log($, 'info', 'diagram rendered', { title, kind: 'svg', width: diagram.width, height: diagram.height, problems: problems.length, ms: Date.now() - started })

    return { result: await showDiagram($, diagram) }
  }).catch(($, _, next) => {
    log($, 'error', 'show_svg threw', { kind: next.error.kind, err: next.error.message ?? '' })
    return { deny: "diagram-pane: rendering failed; see diagram-pane.log in the hub's logs." }
  })
}

async function showDiagram($: EngineInterface, diagram: Diagram) {
  const count = await addDiagram($, diagram)
  return `Shown in the Dominus app's Diagrams as "${diagram.title}" (${count} of ${count}).`
}
