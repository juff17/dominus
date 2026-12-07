// The Ghostty workspace's own settings, in ~/.config/ghostty/layout.env:
// whether btop shows above the tabs, and how tall. ghostty/bin/ghostty-surface
// reads them there, so the workspace needs nothing of Dominus's. The
// walkthrough writes the header answer; any other line you add is kept.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { errCode, logger } from '../../backend/core/log.ts'
import { readObject, settingsFile } from '../../backend/settings/settings.ts'

const log = logger('install')

export const layoutFile = (env: NodeJS.ProcessEnv = process.env): string => join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'ghostty', 'layout.env')

const HEADER = 'GHOSTTY_HEADER'
const TOP_ROWS = 'GHOSTTY_TOP_ROWS'

function readLines(file: string): string[] | null {
  try {
    return readFileSync(file, 'utf8').split('\n')
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('layout file unreadable', { path: file, err })
    return null
  }
}

const lineValue = (lines: readonly string[], key: string): string | undefined =>
  lines.map(l => l.match(new RegExp(`^\\s*${key}=(\\S*)\\s*$`))?.[1]).find(v => v !== undefined)

// Whether btop shows: the file's answer, else the one Settings › Layout
// kept before the workspace had a file of its own, else yes.
export function readHeader(file = layoutFile(), settings = settingsFile()): boolean {
  const lines = readLines(file)
  if (lines) return lineValue(lines, HEADER) !== '0'
  return readObject(settings)['layout.header'] !== false
}

// Sets the header line, keeping every other. The first write also carries
// over a btop height Settings › Layout kept.
export function writeHeader(on: boolean, file = layoutFile(), settings = settingsFile()): void {
  const had = readLines(file)
  const lines = (had ?? ['# The Ghostty workspace: ghostty-surface reads these as a window opens.']).filter(l => l.trim() !== '' && !l.startsWith(`${HEADER}=`))
  const rows = readObject(settings)['layout.topRows']
  if (!had && typeof rows === 'number' && !lineValue(lines, TOP_ROWS)) lines.push(`${TOP_ROWS}=${rows}`)
  lines.push(`${HEADER}=${on ? 1 : 0}`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${lines.join('\n')}\n`)
}
