import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readJson } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { writeStateFile } from '../../core/state-file.ts'
import { fileVersion } from '../../core/versions.ts'
import { settingsFile } from '../../settings/settings.ts'
import { type Layout, START, normalize } from './layout.ts'

export const hubFile = (): string => join(dirname(settingsFile()), 'hub.json')

export type Saved = { layout: Layout; isDefault: boolean }

let warned = ''

export function readHub(log?: Pick<Logger, 'warn'>, file = hubFile()): Saved {
  const r = readJson(file)
  if (!r.found) {
    if (!r.missing) warnOnce(log, file, errorMessage(r.err))
    return { layout: START, isDefault: true }
  }
  const layout = normalize(r.value)
  if (!layout) {
    warnOnce(log, file, 'not a hub layout')
    return { layout: START, isDefault: true }
  }
  return { layout, isDefault: false }
}

function warnOnce(log: Pick<Logger, 'warn'> | undefined, file: string, err: string): void {
  const seen = `${file}:${fileVersion(file)}`
  if (seen === warned) return
  warned = seen
  log?.warn('hub layout unreadable', { path: file, err })
}

export const saveHub = (layout: Layout, file = hubFile()): void => writeStateFile(file, layout, true)

export const clearHub = (file = hubFile()): void => rmSync(file, { force: true })
