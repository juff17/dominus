import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { type Host, createHost } from '../../agents/coders/host.ts'
import type { BgSpawn } from '../../agents/launch.ts'
import { sandboxHostRefusal } from '../../agents/sandbox-host.ts'
import { pluginInstalled } from '../../core/hub-skills.ts'
import { logger } from '../../core/log.ts'
import { JOBS_DIR, JOBS_SOCKET, claudeBin } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import { tmuxOf } from '../../core/tmux.ts'
import type { Settings } from '../../settings/catalog.ts'
import { savedRecents } from '../../settings/prefs.ts'
import { load as loadSettings } from '../../settings/settings.ts'
import { attachedFile, monitorsDir } from './attach.ts'
import { type ForgeClient, forgeClient } from './forge.ts'
import { type JobsClient, jobsClient } from './jobs.ts'
import { type PipelinesClient, pipelinesClient } from './pipelines.ts'
import { reviewAgentsFile } from './review-agents.ts'

const log = logger('monitors')

export type MonitorsWorld = {
  forge: ForgeClient
  pipelines: PipelinesClient
  jobs: JobsClient
  spawn: BgSpawn
  settings: () => Settings
  claude: () => string
  host?: Host
  plugin: () => boolean
  cacheFile: string
  attachedFile: string
  reviewAgentsFile: string
  run: Runner
  known: () => string[]
  home: string
  now: () => number
  sandboxHost: (localSockets: boolean) => string | null
}

export const monitorsWorld = (runner: Runner = run): MonitorsWorld => ({
  forge: forgeClient({ run: runner, log }),
  pipelines: pipelinesClient({ run: runner, log }),
  jobs: jobsClient({ run: runner, log }),
  spawn,
  settings: loadSettings,
  claude: () => claudeBin(),
  host: createHost({ dir: JOBS_DIR, tmux: tmuxOf({ log, run: runner, socket: JOBS_SOCKET }).tabs, log }),
  plugin: pluginInstalled,
  cacheFile: join(monitorsDir(), 'cache.json'),
  attachedFile: attachedFile(),
  reviewAgentsFile: reviewAgentsFile(),
  run: runner,
  known: () => savedRecents(),
  home: homedir(),
  now: Date.now,
  sandboxHost: sockets => sandboxHostRefusal(sockets),
})
