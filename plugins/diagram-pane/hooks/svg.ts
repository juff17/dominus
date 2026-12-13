import type { EngineInterface } from 'claude-code'

import type { Diagram } from '../types'
import { type Drawn, cantDraw, drawArgv, findElectron } from './electron'
import { log } from './log'
import { cacheDir, drawError, fitPng, keep, newId, scratch } from './mermaid'

export type SvgRender = { diagram: Diagram; problems: string[] } | Drawn

export async function renderSvg($: EngineInterface, title: string, svg: string): Promise<SvgRender> {
  const electron = await findElectron($)
  if (!electron) {
    log($, 'warn', 'electron missing', { title, kind: 'svg' })
    return { error: cantDraw('svg', svg), missing: true }
  }
  const id = newId()
  const dir = await cacheDir($)
  const output = `${dir}/${id}.png`
  const tmp = await scratch($)
  if (!tmp) return { error: "Couldn't make a folder to draw in" }
  try {
    const input = `${tmp}/diagram.svg`
    const drawn = `${tmp}/diagram.png`
    await $.fs.write(input, svg)
    const ran = await $.process.run(drawArgv(electron, $.plugin.root, 'svg', input, drawn), { timeoutMs: 60_000 })
    if (ran.exitCode !== 0) return { error: drawError(ran.stderr) }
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
