import type { EngineInterface, Register } from 'claude-code'

import type { Diagram } from '../types'
import { describe, log } from './log'
import { renderMermaid } from './mermaid'
import { addDiagram, drawPane, endSession, restore, scrollPane } from './pane'
import { renderSvg } from './svg'

const PANE = 'diagram'
const TITLE = 'Diagram'
const TOOL = 'mcp__diagram-pane__show'
const SVG_TOOL = 'mcp__diagram-pane__show_svg'
// 'ghostty' leaves diagrams to the Ghostty layout's viewer (dv, in dominus's ghostty/),
// which reads the panes' diagram files, and never opens the pane on its own; 'claude' opens
// the pane beside the chat.
const VIEWER = 'ghostty' as 'claude' | 'ghostty'

async function openPane($: EngineInterface, focus = false) {
  const opened = await $.ui.open(focus ? { id: PANE, title: TITLE, focus } : { id: PANE, title: TITLE })
  if (!opened.isPlaced) log($, 'warn', 'pane not placed', { reason: opened.reason })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'diagram-pane', description: 'Show the diagram pane' })
    await $.tool.register({
      name: 'show',
      description:
        'Render a Mermaid diagram as an image in the diagram pane beside the chat. ' +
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
        "Render a hand-drawn SVG diagram (make-diagram's high-quality mode) as an image in the diagram pane. " +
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
    if (VIEWER === 'claude' && restored > 0 && e.surface === 'terminal') void openPane($)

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

  on('command.run', { command: 'diagram-pane' }, async $ => {
    await openPane($, true)

    return { text: 'Diagram pane opened.' }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const { title, mermaid } = e as unknown as { title: string; mermaid: string }
    const started = Date.now()
    const diagram = await renderMermaid($, title, mermaid)
    if ('error' in diagram) {
      log($, 'warn', 'diagram failed', { title, err: diagram.error.split('\n')[0] })
      return { deny: `Mermaid failed to render:\n${diagram.error}` }
    }
    log($, 'info', 'diagram rendered', { title, kind: 'mermaid', width: diagram.width, height: diagram.height, ms: Date.now() - started })

    return { result: await showDiagram($, diagram) }
  }).catch(($, _, next) => {
    log($, 'error', 'show threw', { kind: next.error.kind, err: next.error.message ?? '' })
    return { deny: 'diagram-pane: rendering failed; press `d` in the diagram pane to see its log.' }
  })

  on('tool.call', { tool: SVG_TOOL }, async ($, e) => {
    const { title, svg, force = false } = e as unknown as { title: string; svg: string; force?: boolean }
    const started = Date.now()
    const drawn = await renderSvg($, title, svg)
    if ('error' in drawn) {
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
    return { deny: 'diagram-pane: rendering failed; press `d` in the diagram pane to see its log.' }
  })

  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e) => scrollPane($, e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.surface !== 'terminal') {
      log($, 'debug', 'render skipped', { surface: e.surface })
      return next(e)
    }
    try {
      return await drawPane($, e)
    } catch (error) {
      log($, 'error', 'render threw', { err: describe(error), stack: error instanceof Error ? error.stack : undefined })
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box paddingX={1}>
          <Text color="error">diagram-pane: {String(error)}</Text>
        </Box>
      )
    }
  })
}

// Adds the drawn diagram as the newest tab, and says where it shows.
async function showDiagram($: EngineInterface, diagram: Diagram) {
  const count = await addDiagram($, diagram)
  if (VIEWER === 'claude') await openPane($)
  const where = VIEWER === 'claude' ? 'the diagram pane' : 'the Ghostty viewer'
  return `Shown in ${where} as "${diagram.title}" (${count} of ${count}).`
}
