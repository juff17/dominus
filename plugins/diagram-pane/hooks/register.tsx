import type { EngineInterface, Register } from 'claude-code'

import type { Diagram } from '../types'
import type { Drawn } from './electron'
import { describe, log } from './log'
import { readSpec } from './layout/spec.ts'
import { renderMermaid } from './mermaid'
import { addDiagram, endSession, restore } from './pane'
import { renderSvg } from './svg'

const TOOL = 'mcp__diagram-pane__show'
const LAYOUT_TOOL = 'mcp__diagram-pane__show_layout'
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
      name: 'show_layout',
      description:
        "Draw a high-quality diagram from a short outline in the Dominus app's Diagrams: it places the boxes, arrows and labels itself. " +
        'The make-diagram skill says how to write the outline. Returns the lines it could not read.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short title shown above the diagram' },
          outline: { type: 'string', description: 'The outline: its first line names the layout' },
        },
        required: ['title', 'outline'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'show_svg',
      description:
        "Render a hand-placed SVG as an image in the Dominus app's Diagrams, for a picture that no layout of show_layout fits. " +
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

  on('tool.call', { tool: LAYOUT_TOOL }, async ($, e) => {
    const title = textIn(e, 'title')
    const outline = textIn(e, 'outline')
    const started = Date.now()
    const read = readSpec(outline)
    if ('error' in read) {
      log($, 'info', 'outline refused', { title, err: read.error.split('\n')[0] })
      return { deny: `Not drawn. Fix these lines and call again:\n${read.error}` }
    }
    const drawn = await renderSvg($, title, outline, 'layout')
    if ('error' in drawn) return refused($, title, 'layout', drawn)
    const { diagram, problems } = drawn
    if (problems.length) log($, 'warn', 'layout left problems', { title, n: problems.length, problems })
    return shown($, 'layout', diagram, problems, started)
  }).catch(($, _, next) => {
    log($, 'error', 'show_layout threw', { kind: next.error.kind, err: next.error.message ?? '' })
    return { deny: "diagram-pane: rendering failed; see diagram-pane.log in the hub's logs." }
  })

  on('tool.call', { tool: SVG_TOOL }, async ($, e) => {
    const title = textIn(e, 'title')
    const svg = textIn(e, 'svg')
    const force = 'force' in e && e.force === true
    const started = Date.now()
    const drawn = await renderSvg($, title, svg)
    if ('error' in drawn) return refused($, title, 'svg', drawn)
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
    return shown($, 'svg', diagram, problems, started)
  }).catch(($, _, next) => {
    log($, 'error', 'show_svg threw', { kind: next.error.kind, err: next.error.message ?? '' })
    return { deny: "diagram-pane: rendering failed; see diagram-pane.log in the hub's logs." }
  })
}

type Kind = 'svg' | 'layout'

function refused($: EngineInterface, title: string, kind: Kind, drawn: Drawn) {
  if (drawn.missing) return { deny: drawn.error }
  log($, 'warn', 'diagram failed', { title, kind, err: drawn.error.split('\n')[0] })
  return { deny: `The ${kind === 'svg' ? 'SVG' : 'outline'} failed to render:\n${drawn.error}` }
}

async function shown($: EngineInterface, kind: Kind, diagram: Diagram, problems: string[], started: number) {
  const { title, width, height } = diagram
  log($, 'info', 'diagram rendered', { title, kind, width, height, problems: problems.length, ms: Date.now() - started })
  const left = problems.length ? ` The layout check found ${problems.length} problem${problems.length === 1 ? '' : 's'} left in it: ${problems.join('; ')}. Draw it again with shorter words only if that hides something.` : ''
  return { result: (await showDiagram($, diagram)) + left }
}

async function showDiagram($: EngineInterface, diagram: Diagram) {
  const count = await addDiagram($, diagram)
  return `Shown in the Dominus app's Diagrams as "${diagram.title}" (${count} of ${count}).`
}
