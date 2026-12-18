import { renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readJson } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { writeStateFile } from '../../core/state-file.ts'
import { fileVersion } from '../../core/versions.ts'
import { settingsFile } from '../../settings/settings.ts'
import { type Layout, START, normalize } from './layout.ts'

export const hubFile = (): string => join(dirname(settingsFile()), 'hub.json')
export const brokenFile = (file: string): string => `${file}.broken`

export type Saved = { layout: Layout; isDefault: boolean; isUnreadable: boolean }

let warned = ''

export function readHub(log?: Pick<Logger, 'warn'>, file = hubFile()): Saved {
  const r = readJson(file)
  if (!r.found) {
    if (r.missing) return { layout: START, isDefault: true, isUnreadable: false }
    warnOnce(log, file, errorMessage(r.err))
    return { layout: START, isDefault: true, isUnreadable: true }
  }
  const layout = normalize(r.value)
  if (!layout) {
    warnOnce(log, file, 'not a hub layout')
    return { layout: START, isDefault: true, isUnreadable: true }
  }
  return { layout, isDefault: false, isUnreadable: false }
}

function warnOnce(log: Pick<Logger, 'warn'> | undefined, file: string, err: string): void {
  const seen = `${file}:${fileVersion(file)}`
  if (seen === warned) return
  warned = seen
  log?.warn('hub layout unreadable', { path: file, err })
}

export function saveHub(layout: Layout, log?: Pick<Logger, 'warn'>, file = hubFile()): void {
  if (readHub(log, file).isUnreadable) {
    renameSync(file, brokenFile(file))
    log?.warn('hub layout kept aside', { path: brokenFile(file) })
  }
  writeStateFile(file, layout, true)
}

export const clearHub = (file = hubFile()): void => rmSync(file, { force: true })
