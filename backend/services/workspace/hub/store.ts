import { dirname, join } from 'node:path'
import { type Logger, errCode } from '../../../core/log.ts'
import { isDamage, keepAside, readState, removeStateFile, stateVersion, writeStateFile } from '../../../core/state-file.ts'
import { settingsFile } from '../../../settings/settings.ts'
import { type Layout, START, normalize } from './layout.ts'

export const hubFile = (): string => join(dirname(settingsFile()), 'hub.json')

export type Saved = { layout: Layout; isDefault: boolean; isUnreadable: boolean }
type Log = Pick<Logger, 'warn'>

let warned = ''

export function readHub(log?: Log, file = hubFile()): Saved {
  const r = readState(file)
  if (!r.found) {
    if (r.missing) return { layout: START, isDefault: true, isUnreadable: false }
    const code = String(errCode(r.err) ?? '')
    if (!isDamage(r.err)) throw r.err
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
  const seen = `${file}:${stateVersion(file)}`
  if (seen === warned) return
  warned = seen
  log?.warn('hub layout unreadable', { path: file, err })
}

function spare(file: string, log?: Log): void {
  if (readHub(log, file).isUnreadable) keepAside(file, log)
}

export function saveHub(layout: Layout, log?: Log, file = hubFile()): void {
  spare(file, log)
  writeStateFile(file, layout, true)
}

export function clearHub(log?: Log, file = hubFile()): void {
  spare(file, log)
  removeStateFile(file)
}
