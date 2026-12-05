import type { EngineInterface } from 'claude-code'

import type { Diagram } from '../types'
import { CHROME } from './chrome'
import { cacheDir, fitPng, keep, newId, scratch } from './mermaid'

export type SvgRender = { diagram: Diagram; problems: string[] } | { error: string }

// A hand-drawn diagram: render/svg-render.mjs draws it with Chrome through
// the puppeteer mermaid-cli brings, and measures its layout in the same
// page. The SVG stays beside its PNG, as the source that can be opened
// anywhere and drawn again.
export async function renderSvg($: EngineInterface, title: string, svg: string, id = newId()): Promise<SvgRender> {
  const dir = await cacheDir($)
  const output = `${dir}/${id}.png`
  // Drawn in a folder of its own, then moved in (mermaid.ts scratch).
  const tmp = await scratch($)
  if (!tmp) return { error: "Couldn't make a folder to draw in" }
  try {
    const input = `${tmp}/diagram.svg`
    const drawn = `${tmp}/diagram.png`
    await $.fs.write(input, svg)
    const ran = await $.process.run(['node', `${$.plugin.root}/render/svg-render.mjs`, input, drawn, CHROME], { timeoutMs: 60_000 })
    if (ran.exitCode !== 0) {
      const error = ran.stderr.match(/Error:[\s\S]*?(?=\n\s+at |$)/)?.[0] ?? ran.stderr
      return { error: error.trim().slice(0, 1500) }
    }
    const { problems = [] } = JSON.parse(ran.stdout.trim().split('\n').at(-1) || '{}') as { problems?: string[] }
    const size = await fitPng($, drawn)
    await $.process.run(['mkdir', '-p', dir])
    const why = (await keep($, input, `${dir}/${id}.svg`)) ?? (await keep($, drawn, output))
    if (why) return { error: why }
    const diagram = { id, title, mermaid: '', svg, file: output, ...size, opened: Date.now() }
    return { diagram, problems }
  } finally {
    await $.process.run(['rm', '-rf', tmp])
  }
}
