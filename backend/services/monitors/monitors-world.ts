import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Start } from '../../agents/start.ts'
import { pluginInstalled } from '../../core/hub-skills.ts'
import { logger } from '../../core/log.ts'
import { type Runner, run } from '../../core/proc.ts'
import type { Settings } from '../../settings/catalog.ts'
import { savedRecents } from '../../settings/prefs.ts'
import { load as loadSettings } from '../../settings/settings.ts'
import { attachedFile, monitorsDir } from './attach.ts'
import { type ForgeClient, forgeClient } from '../../clients/forge/prs.ts'
import { type JobsClient, jobsClient } from '../../clients/forge/pipe-jobs.ts'
import { type PipelinesClient, pipelinesClient } from '../../clients/forge/pipelines.ts'
import { reviewAgentsFile } from './review-agents.ts'

const log = logger('monitors')

export type MonitorsWorld = {
  forge: ForgeClient
  pipelines: PipelinesClient
  jobs: JobsClient
  start: Start
  settings: () => Settings
  plugin: () => boolean
  cacheFile: string
  attachedFile: string
  reviewAgentsFile: string
  run: Runner
  known: () => string[]
  home: string
  now: () => number
}

export const monitorsWorld = (start: Start): MonitorsWorld => ({
  forge: forgeClient({ run, log }),
  pipelines: pipelinesClient({ run, log }),
  jobs: jobsClient({ run, log }),
  start,
  settings: loadSettings,
  plugin: pluginInstalled,
  cacheFile: join(monitorsDir(), 'cache.json'),
  attachedFile: attachedFile(),
  reviewAgentsFile: reviewAgentsFile(),
  run,
  known: () => savedRecents(),
  home: homedir(),
  now: Date.now,
})
