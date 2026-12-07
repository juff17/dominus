import type { EngineInterface } from 'claude-code'

import type { Diagram } from '../types'
import { CHROME } from './chrome'
import { log } from './log'
import { ghosttyColors, mermaidConfig } from './theme'

// Rendered larger than the pane needs so zooming in stays sharp.
export const SCALE = 4
// An Image takes at most 2 MiB of PNG. Raw pixel sources stop at 2048 a
// side, and a PNG is held to the same.
const MAX_BYTES = 2 * 1024 * 1024
const MAX_SIDE = 2048

// Width and height sit at bytes 16 to 23 of a PNG, inside its first 32
// base64 characters.
const pngSize = (base64: string) => {
  const bytes = Uint8Array.fromBase64(base64.slice(0, 32))
  const view = new DataView(bytes.buffer)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

const decodedBytes = (base64: string) => (base64.length * 3) / 4

// A cache, not data: every PNG can be drawn again from its saved source.
export async function cacheDir($: EngineInterface) {
  const root = (await $.env.get('XDG_CACHE_HOME')) || `${await $.env.get('HOME')}/.cache`
  return `${root}/claude-diagram-pane`
}

// ImageMagick's resizer: `magick` from 7, `convert` from 6 (Ubuntu's own
// until 25.10). The one that ran last time goes first.
const RESIZERS = [['magick'], ['convert']]
let resizer: string[] | undefined

// Resizes the PNG in place; false when no ImageMagick could, which is logged.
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

// A folder of its own for one render. The cache folder is one a sandboxed
// agent can write, and a file there named in advance (the browser's config
// mmdc reads, the source, the picture ImageMagick rewrites) could be a link
// it planted or swapped in. Only the finished files go there, by rename,
// which replaces a link rather than follow it. It's made in the data
// folder, in home as the cache is, so that rename is one: from /tmp (its own
// file system here) mv would delete the pane file, then write it anew, and
// dominusd would see it gone in between. Where that can't be made, /tmp will do.
export async function scratch($: EngineInterface): Promise<string | null> {
  const data = (await $.env.get('XDG_DATA_HOME')) || `${await $.env.get('HOME')}/.local/share`
  const near = await $.process.run(['sh', '-c', 'mkdir -p -- "$1" && mktemp -d -p "$1" render.XXXXXXXX', 'sh', `${data}/claude-diagram-pane/tmp`])
  if (near.exitCode === 0 && near.stdout.trim()) return near.stdout.trim()
  const made = await $.process.run(['mktemp', '-d', '-t', 'diagram-pane.XXXXXXXX'])
  return made.exitCode === 0 ? made.stdout.trim() || null : null
}

// Moves a finished file into the cache folder; the reason when it can't.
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

// Shrinks a PNG to what the pane takes, and gives its size. Without
// ImageMagick a big PNG stays as drawn: the pane may refuse it, and the
// desktop app shows it as it is.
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
