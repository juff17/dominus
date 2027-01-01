import type { EngineInterface } from 'claude-code'

import { unread } from './log'

export type Kind = 'mermaid' | 'svg' | 'layout'

export const ELECTRON_IN = ['desktop/electron/electron', 'desktop/node_modules/electron/dist/electron'] as const

export const dominusCurrent = (home: string) => `${home}/.local/share/dominus/current`

export const electronCandidates = (home: string) => ELECTRON_IN.map(rel => `${dominusCurrent(home)}/${rel}`)

export async function findElectron($: EngineInterface): Promise<string | undefined> {
  for (const path of electronCandidates((await $.env.get('HOME')) ?? '')) {
    const found = await $.fs.stat(path).catch(error => unread($, 'electron unreadable', path, error))
    if (found?.kind === 'file') return path
  }
  return undefined
}

export const drawArgv = (electron: string, root: string, kind: Kind, input: string, output: string, extra?: string) => [
  'env',
  '-u',
  'ELECTRON_RUN_AS_NODE',
  electron,
  '--ozone-platform=headless',
  `${root}/render/draw.mjs`,
  kind,
  input,
  output,
  ...(extra ? [extra] : []),
]

const fenceFor = (source: string) => '`'.repeat(Math.max(3, ...[...source.matchAll(/`+/g)].map(m => m[0].length + 1)))

export function cantDraw(kind: Kind, source: string) {
  const fence = fenceFor(source)
  return (
    `Can't draw: Dominus's Electron isn't installed (looked in ~/.local/share/dominus/current for ${ELECTRON_IN.join(' or ')}). ` +
    "Run Dominus's install.sh to get it. Until then, show the user the source instead:\n\n" +
    `${fence}${kind}\n${source.trim()}\n${fence}`
  )
}

export type Drawn = { error: string; missing?: boolean }
