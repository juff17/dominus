import type { EngineInterface } from 'claude-code'

import type { Diagram } from '../types'
import { CHROME } from './chrome'
import { cacheDir, fitPng, newId } from './mermaid'

export type SvgRender = { diagram: Diagram; problems: string[] } | { error: string }

// A hand-drawn diagram: render/svg-render.mjs draws it with Chrome through
// the puppeteer mermaid-cli brings, and measures its layout in the same
// page. The SVG stays beside its PNG, as the source that can be opened
// anywhere and drawn again.
export async function renderSvg($: EngineInterface, title: string, svg: string, id = newId()): Promise<SvgRender> {
  const dir = await cacheDir($)
  const input = `${dir}/${id}.svg`
  const output = `${dir}/${id}.png`

  await $.process.run(['mkdir', '-p', dir])
  await $.fs.write(input, svg)
  const ran = await $.process.run(['node', `${$.plugin.root}/render/svg-render.mjs`, input, output, CHROME], { timeoutMs: 60_000 })
  if (ran.exitCode !== 0) {
    await $.process.run(['rm', '-f', input, output])
    const error = ran.stderr.match(/Error:[\s\S]*?(?=\n\s+at |$)/)?.[0] ?? ran.stderr
    return { error: error.trim().slice(0, 1500) }
  }
  const { problems = [] } = JSON.parse(ran.stdout.trim().split('\n').at(-1) || '{}') as { problems?: string[] }
  const diagram = { id, title, mermaid: '', svg, file: output, ...(await fitPng($, output)), opened: Date.now() }
  return { diagram, problems }
}
