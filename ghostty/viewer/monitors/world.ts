// What the Monitors popup's effects reach the world through, and the context
// each view's effects (running/, prs/, pipes/, logs/) are handed. Tests hand
// monitorsEffects() a fake World.

import { type ChildProcess, type SpawnOptions, type SpawnSyncReturns, spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { readState } from '../../agents/client.ts'
import type { Agent } from '../../agents/classify.ts'
import { type MonitorSpec, launch } from '../../agents/launch.ts'
import { type StopResult, type StopTarget, stopMonitor, stopWorld } from '../../agents/stop.ts'
import { type Proposal, readApprovals } from '../../agents/proposals.ts'
import { pluginInstalled, pluginMissing } from '../../core/hub-skills.ts'
import { type Fields, logger } from '../../core/log.ts'
import { TABS_SOCKET, claudeBin } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import type { Work } from '../../core/work.ts'
import type { Settings } from '../../settings/catalog.ts'
import { savedRecents } from '../../settings/prefs.ts'
import { load as loadSettings, set as setSetting } from '../../settings/settings.ts'
import { type Reachable, type Shown, go } from '../../services/navigate.ts'
import type { State as ApprovalsState } from '../approvals/state.ts'
import { type ApprovalsEffects, type ApprovalsWorld, world as approvalsWorld } from '../approvals/effects.ts'
import { startInBackground } from '../../services/launch.ts'
import { tabFolder, tabSessionOf } from '../shared/tab-folder.ts'
import { type Blocked, blockedSources, kubeconfigs } from '../../services/monitors/sources.ts'
import { attachedFile, monitorsDir } from '../../services/monitors/attach.ts'
import { type ForgeClient, forgeClient } from '../../services/monitors/forge.ts'
import { type PipelinesClient, pipelinesClient } from '../../services/monitors/pipelines.ts'
import type { MonitorsState } from './state.ts'

export const log = logger('monitors')

export type World = {
  forge: ForgeClient
  pipelines: PipelinesClient
  // What the Logs view can't watch from, for the tab's folder.
  sources: (folder: string) => Blocked
  // The active tab's folder in the window the popup opened over, or ''.
  tabFolder: (layout: string) => Promise<string>
  setFromPrs: (on: boolean) => void
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  agents: () => Agent[] | null
  proposals: () => Proposal[]
  approvals: ApprovalsWorld
  go: (a: Reachable, layout: string) => Promise<Shown>
  stop: (m: StopTarget) => StopResult
  settings: () => Settings
  dontAskStop: () => void
  claude: () => string
  // Whether the dominus plugin, whose skills every monitor runs, is installed.
  plugin: () => boolean
  cacheFile: string
  attachedFile: string
  // The folders to look for clones from: New agent's recents and agents' folders.
  known: () => string[]
  home: string
  now: () => number
}

// outside runs a program on the whole terminal (the panel's $EDITOR).
export type ViewIo = { draw: () => void; quit: () => void; outside: (cmd: string, args: string[]) => SpawnSyncReturns<Buffer> }

export type Io = World & ViewIo

export const world = (runner: Runner = run): World => ({
  forge: forgeClient({ run: runner, log }),
  pipelines: pipelinesClient({ run: runner, log }),
  sources: folder =>
    blockedSources({
      path: process.env.PATH,
      kubeconfigs: kubeconfigs(loadSettings()['monitors.logs.kubeconfig'], process.env.KUBECONFIG, homedir()),
      claudeJson: join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'),
      folder,
    }),
  // Read once as the Logs view opens, so a failure is worth a warning.
  tabFolder: layout =>
    tabFolder({
      run: runner,
      socket: TABS_SOCKET,
      session: tabSessionOf(layout),
      fallback: '',
      failed: why => log.warn('tab folder unreadable', why),
    }),
  setFromPrs: on => setSetting('monitors.pipelines.fromPrs', on),
  spawn,
  agents: () => readState()?.agents ?? null,
  proposals: () => readApprovals(),
  approvals: approvalsWorld(),
  go,
  stop: m => stopMonitor(m, stopWorld()),
  settings: loadSettings,
  dontAskStop: () => setSetting('hub.askStopMonitor', false),
  claude: () => claudeBin(),
  plugin: pluginInstalled,
  cacheFile: join(monitorsDir(), 'cache.json'),
  attachedFile: attachedFile(),
  known: () => savedRecents(),
  home: homedir(),
  now: Date.now,
})

// What every view's effects share. `attaching` holds the PRs whose monitor
// is starting: the drawer stays open until all have, and ctrl+s pressed again
// meanwhile must not start a second one. `starting` does the same for a
// pipeline-watch (by its target) and a log-watcher (by its name). `work`
// holds agents starting, which closing the popup waits for. `prsAgain` and
// `pipesAgain` are a refresh asked for while one ran, which runs once it's
// done. The approvals panel's effects are made again for each panel opened,
// as they act on its state.
export type Ctx = {
  s: MonitorsState
  io: Io
  layout: string
  attaching: Set<string>
  starting: Set<string>
  work: Work
  prsAgain: boolean
  pipesAgain: boolean
  panel: { ap: ApprovalsState; fx: ApprovalsEffects } | null
}

// Runs start unless one for key is already under way, which a second press
// of its key leaves to finish.
export async function startOnce(c: Ctx, key: string, start: () => Promise<void>): Promise<void> {
  if (c.starting.has(key)) {
    log.debug('monitor already starting', { id: key })
    c.s.note = { text: t('monitors.notes.starting', { n: 1 }), tone: 'sub' }
    return
  }
  c.starting.add(key)
  try {
    await start()
  } finally {
    c.starting.delete(key)
  }
}

// Starts a monitor with claude --bg. Resolves '' once it runs, else what went
// wrong. `id` names it in the log.
export async function spawnMonitor(c: Ctx, spec: MonitorSpec, id: string, fields: Fields = {}): Promise<string> {
  const { io } = c
  if (!io.plugin()) {
    log.error('monitor not started', { id, skill: spec.skill, err: 'plugin missing' })
    return pluginMissing()
  }
  const plan = launch(spec)
  const what = { id, kind: 'monitor' as const, fields: { skill: spec.skill, model: spec.model, effort: spec.effort, ...fields } }
  const r = await startInBackground({ spawn: io.spawn, claude: io.claude(), log, now: io.now }, plan, spec.cwd, what)
  return r.err
}
