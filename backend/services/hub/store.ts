import { renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readJson } from '../../core/json.ts'
import { type Logger, errCode } from '../../core/log.ts'
import { writeStateFile } from '../../core/state-file.ts'
import { fileVersion } from '../../core/versions.ts'
import { settingsFile } from '../../settings/settings.ts'
import { type Layout, START, normalize } from './layout.ts'

export const hubFile = (): string => join(dirname(settingsFile()), 'hub.json')
const brokenFile = (file: string, at = new Date()): string => `${file}.broken-${at.toISOString().replace(/[:.]/g, '-')}`

export type Saved = { layout: Layout; isDefault: boolean; isUnreadable: boolean }
type Log = Pick<Logger, 'warn'>
const NOT_A_FILE: ReadonlySet<string> = new Set(['EFTYPE', 'EISDIR'])

let warned = ''

export function readHub(log?: Log, file = hubFile()): Saved {
  const r = readJson(file)
  if (!r.found) {
    if (r.missing) return { layout: START, isDefault: true, isUnreadable: false }
    const code = String(errCode(r.err) ?? '')
    if (!(r.err instanceof SyntaxError) && !NOT_A_FILE.has(code)) throw r.err
    warnOnce(log, file, code || 'not JSON')
    return { layout: START, isDefault: true, isUnreadable: true }
  }
  const layout = normalize(r.value)
  if (!layout) {
    warnOnce(log, file, 'not a hub layout')
    return { layout: START, isDefault: true, isUnreadable: true }
  }
  return { layout, isDefault: false, isUnreadable: false }
}

function warnOnce(log: Log | undefined, file: string, err: string): void {
  const seen = `${file}:${fileVersion(file)}`
  if (seen === warned) return
  warned = seen
  log?.warn('hub layout unreadable', { path: file, err })
}

function keepAside(file: string, log?: Log): void {
  if (!readHub(log, file).isUnreadable) return
  const to = brokenFile(file)
  try {
    renameSync(file, to)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return
    throw err
  }
  log?.warn('hub layout kept aside', { path: to })
}

export function saveHub(layout: Layout, log?: Log, file = hubFile()): void {
  keepAside(file, log)
  writeStateFile(file, layout, true)
}

export function clearHub(log?: Log, file = hubFile()): void {
  keepAside(file, log)
  rmSync(file, { force: true })
}
