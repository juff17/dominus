import type { EngineInterface } from 'claude-code'

import type { Diagram } from '../types'
import { CHROME } from './chrome'
import { log } from './log'
import { ghosttyColors, mermaidConfig } from './theme'

export const SCALE = 4
const MAX_BYTES = 2 * 1024 * 1024
const MAX_SIDE = 2048

const pngSize = (base64: string) => {
  const bytes = Uint8Array.fromBase64(base64.slice(0, 32))
  const view = new DataView(bytes.buffer)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

const decodedBytes = (base64: string) => (base64.length * 3) / 4

export async function cacheDir($: EngineInterface) {
  const root = (await $.env.get('XDG_CACHE_HOME')) || `${await $.env.get('HOME')}/.cache`
  return `${root}/claude-diagram-pane`
}

const RESIZERS = [['magick'], ['convert']]
let resizer: string[] | undefined

async function resize($: EngineInterface, file: string, geometry: string) {
  const tried: { cmd: string; exit: number; err: string }[] = []
  for (const cmd of resizer ? [resizer] : RESIZERS) {
    const ran = await $.process.run([...cmd, file, '-resize', geometry, file], { timeoutMs: 30_000 }).catch(error => ({
      exitCode: -1,
      stderr: error instanceof Error ? error.message : String(error),
    }))
    if (ran.exitCode === 0) {
      resizer = cmd
      return true
    }
    tried.push({ cmd: cmd[0]!, exit: ran.exitCode, err: ran.stderr.trim().split('\n')[0] ?? '' })
  }
  resizer = undefined
  log($, 'warn', 'resize failed', { path: file, geometry, tried })
  return false
}

export async function scratch($: EngineInterface): Promise<string | null> {
  const data = (await $.env.get('XDG_DATA_HOME')) || `${await $.env.get('HOME')}/.local/share`
  const near = await $.process.run(['sh', '-c', 'mkdir -p -- "$1" && mktemp -d -p "$1" render.XXXXXXXX', 'sh', `${data}/claude-diagram-pane/tmp`])
  if (near.exitCode === 0 && near.stdout.trim()) return near.stdout.trim()
  const made = await $.process.run(['mktemp', '-d', '-t', 'diagram-pane.XXXXXXXX'])
  return made.exitCode === 0 ? made.stdout.trim() || null : null
}

export async function keep($: EngineInterface, from: string, to: string): Promise<string | null> {
  const moved = await $.process.run(['mv', '-fT', from, to])
  return moved.exitCode === 0 ? null : moved.stderr.trim() || `couldn't keep ${to}`
}

export async function renderMermaid(
  $: EngineInterface,
  title: string,
  mermaid: string,
  id = newId(),
): Promise<Diagram | { error: string }> {
  const dir = await cacheDir($)
  const output = `${dir}/${id}.png`
  const tmp = await scratch($)
  if (!tmp) return { error: "Couldn't make a folder to draw in" }
  try {
    const input = `${tmp}/diagram.mmd`
    const config = `${tmp}/config.json`
    const puppeteer = `${tmp}/puppeteer.json`
    const drawn = `${tmp}/diagram.png`
    await $.fs.write(input, mermaid)
    await $.fs.write(config, JSON.stringify(mermaidConfig(await ghosttyColors($))))
    await $.fs.write(puppeteer, JSON.stringify({ executablePath: CHROME }))

    const ran = await $.process.run(
      [
        `${$.plugin.root}/node_modules/.bin/mmdc`,
        ...['-q', '-i', input, '-o', drawn, '-c', config, '-p', puppeteer],
        ...['-b', 'transparent', '-s', String(SCALE)],
      ],
      { timeoutMs: 60_000 },
    )
    if (ran.exitCode !== 0) {
      const error = ran.stderr.match(/Error:[\s\S]*?(?=\n\s+at |$)/)?.[0] ?? ran.stderr
      return { error: error.trim().slice(0, 1500) }
    }
    const size = await fitPng($, drawn)
    await $.process.run(['mkdir', '-p', dir])
    const why = await keep($, drawn, output)
    if (why) return { error: why }
    return { id, title, mermaid, file: output, ...size, opened: Date.now() }
  } finally {
    await $.process.run(['rm', '-rf', tmp])
  }
}

export async function fitPng($: EngineInterface, output: string) {
  let { base64 } = await $.fs.read(output, { as: 'bytes' })
  const { width, height } = pngSize(base64)
  if (Math.max(width, height) > MAX_SIDE && (await resize($, output, `${MAX_SIDE}x${MAX_SIDE}>`))) {
    ;({ base64 } = await $.fs.read(output, { as: 'bytes' }))
  }
  for (let tries = 0; decodedBytes(base64) > MAX_BYTES && tries < 4; tries++) {
    if (!(await resize($, output, '70%'))) break
    ;({ base64 } = await $.fs.read(output, { as: 'bytes' }))
  }
  return pngSize(base64)
}

export const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
