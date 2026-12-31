import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { readJsonFile } from '../../backend/core/json.ts'
import { logger } from '../../backend/core/log.ts'

const log = logger('install')

export const BWRAP_COPY = '/usr/local/libexec/dominus/bwrap'
export const BWRAP_PROFILE = '/etc/apparmor.d/dominus-bwrap'
export const BWRAP_SETTINGS = '/etc/claude-code/managed-settings.d/dominus.json'

export function hasOldSandbox(root = process.env.DOMINUS_SYSTEM_ROOT || '/'): boolean {
  const settings = join(root, BWRAP_SETTINGS)
  if (existsSync(settings)) return isDeepStrictEqual(readJsonFile(settings, log, 'old sandbox settings unreadable'), { sandbox: { bwrapPath: BWRAP_COPY } })
  return [BWRAP_PROFILE, BWRAP_COPY].some(path => existsSync(join(root, path)))
}
