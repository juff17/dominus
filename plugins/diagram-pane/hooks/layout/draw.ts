import { drawCompare, drawLayers, drawMap, drawStates, drawSwimlanes } from './boxes.ts'
import { pageOf, type Sheet } from './ink.ts'
import { drawSequence } from './sequence.ts'
import { readSpec, type Spec } from './spec.ts'
import { drawTimeline } from './timeline.ts'

function bodyOf(spec: Spec): Sheet {
  switch (spec.kind) {
    case 'map':
      return drawMap(spec)
    case 'states':
      return drawStates(spec)
    case 'swimlanes':
      return drawSwimlanes(spec)
    case 'layers':
      return drawLayers(spec)
    case 'sequence':
      return drawSequence(spec)
    case 'timeline':
      return drawTimeline(spec)
    case 'compare': {
      const { sheet, legend } = drawCompare(spec)
      if (legend.length) spec.legend = [...legend, ...spec.legend.filter(l => l.tone === 'dashed')]
      return sheet
    }
  }
}

export function drawLayout(source: string): { svg: string } | { error: string } {
  const read = readSpec(source)
  if ('error' in read) return read
  const body = bodyOf(read.spec)
  return { svg: pageOf(read.spec, body) }
}
