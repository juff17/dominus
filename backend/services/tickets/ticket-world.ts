import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { type Host, createHost } from '../../agents/coders/host.ts'
import { ROLES } from '../../agents/launch.ts'
import { sandboxHostRefusal } from '../../agents/sandbox-host.ts'
import { findTranscript } from '../../agents/tail.ts'
import { pluginInstalled } from '../../core/hub-skills.ts'
import { logger } from '../../core/log.ts'
import { CLAUDE_DIR, JOBS_DIR, JOBS_SOCKET, claudeBin, tilde } from '../../core/paths.ts'
import { tmuxOf } from '../../core/tmux.ts'
import { type Runner, run } from '../../core/proc.ts'
import { type InstalledSkill, installedSkills } from '../../core/skills.ts'
import { writeStateFile } from '../../core/state-file.ts'
import type { Settings } from '../../settings/catalog.ts'
import { type JiraKey, envFile, envSet, readEnv } from '../../settings/env.ts'
import { defaultFolder, load as loadSettings, set as setSetting, settingsFile } from '../../settings/settings.ts'
import { type Prefs, type Setup, CheckState } from './board.ts'
import type { EnvironmentWorld } from './environment.ts'
import { type TicketIcon, ticketIcons } from './icons.ts'
import { jiraWriter } from './jira-writer.ts'
import { type JiraConfig, jiraClient } from './jira.ts'
import { roleSettings } from './roles.ts'
import type { Result, TicketWriter, Tracker } from './tracker.ts'

export const log = logger('tickets')

export const ticketsDir = (): string => join(dirname(settingsFile()), 'tickets')

export type JiraTracker = Tracker & { base(): Promise<string> }

export type World = EnvironmentWorld & {
  env: () => Record<string, string>
  envSet: () => Record<JiraKey, boolean>
  envFile: string
  settings: () => Settings
  setSetting: (key: 'jira.board' | 'jira.boardName' | 'jira.cloudId', value: string) => void
  tracker: (config: JiraConfig, found?: (cloudId: string) => void) => JiraTracker
  icon?: (site: string, path: string) => Promise<Result<TicketIcon>>
  writer?: (config: JiraConfig, base: () => Promise<string>) => TicketWriter
  run: Runner
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  agents: () => Agent[] | null
  claude: () => string
  host?: Host
  plugin: () => boolean
  skills: () => InstalledSkill[]
  cacheFile: string
  linksFile: string
  now: () => number
  later: (fn: () => void, ms: number) => void
  home?: string
  transcript?: (a: Agent) => string | null
  sandboxHost?: (localSockets: boolean) => string | null
}

export const world = (agents: () => Agent[] | null, runner: Runner = run): World => ({
  env: () => readEnv(),
  envSet: () => envSet(),
  envFile: envFile(),
  settings: loadSettings,
  setSetting: (key, value) => setSetting(key, value),
  tracker: (config, found) =>
    jiraClient({
      config,
      fetch,
      log,
      onCloudId: id => {
        setSetting('jira.cloudId', id)
        found?.(id)
      },
    }),
  icon: ticketIcons({ fetch, log }),
  writer: (config, base) => jiraWriter({ config, fetch, base, log }),
  run: runner,
  spawn,
  agents,
  claude: () => claudeBin(),
  host: createHost({ dir: JOBS_DIR, tmux: tmuxOf({ log, run: runner, socket: JOBS_SOCKET }).tabs, log }),
  plugin: pluginInstalled,
  skills: () => installedSkills(),
  cacheFile: join(ticketsDir(), 'cache.json'),
  linksFile: join(ticketsDir(), 'links.json'),
  now: Date.now,
  later: (fn, ms) => void setTimeout(fn, ms).unref(),
  transcript: a => findTranscript(join(CLAUDE_DIR, 'projects'), { sessionId: a.id, cwd: a.cwd, coder: a.coder }),
  sandboxHost: sockets => sandboxHostRefusal(sockets),
})

export const writeJson = (file: string, value: unknown): void => writeStateFile(file, value)
export const isRepo = (dir: string): boolean => statSync(join(dir, '.git'), { throwIfNoEntry: false })?.isDirectory() ?? false

export const LINK_DAYS = 30

export const setupOf = (w: Pick<World, 'envSet' | 'settings'>, mcp: boolean | null = null): Setup => {
  const v = w.settings()
  return { env: w.envSet(), board: v['jira.board'], boardName: v['jira.boardName'], mcp, check: { state: CheckState.Idle } }
}

export const prefsOf = (v: Settings): Prefs => ({
  showDone: v['tickets.showDone'],
  folder: tilde(v['tickets.folder'] || defaultFolder(v)),
  roles: Object.fromEntries(ROLES.map(role => [role, { model: roleSettings(v, role).model, effort: roleSettings(v, role).effort }])) as Prefs['roles'],
})
