// What the Monitors popup's effects reach the world through. The PRs, the
// pipelines and every monitor it starts or stops go through dominusd's API;
// what stays here is the screen's own: the tab's folder, going to a session,
// opening a link, and the two settings its keys change. Tests hand
// monitorsEffects() a fake World.

import { type ChildProcess, type SpawnOptions, type SpawnSyncReturns, spawn } from 'node:child_process'

import type { Agent } from '../../agents/classify.ts'
import { type Proposal, readProposals } from '../../agents/proposals.ts'
import { logger } from '../../core/log.ts'
import { TABS_SOCKET } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import type { Work } from '../../core/work.ts'
import type { Settings } from '../../settings/catalog.ts'
import { load as loadSettings } from '../../settings/settings.ts'
import { changeSettings } from '../../services/settings-client.ts'
import type { Result } from '../../services/result.ts'
import { agentsFeed } from '../../services/feed.ts'
import { attachedFile } from '../../services/monitors/attach.ts'
import { type Reachable, type Shown, go } from '../../services/navigate.ts'
import { type Caller, apiCaller } from '../../services/remote.ts'
import { proposalRecords } from '../../services/proposals.ts'
import type { State as ApprovalsState } from '../approvals/state.ts'
import { type ApprovalsEffects, type ApprovalsWorld, world as approvalsWorld } from '../approvals/effects.ts'
import { tabFolder, tabSessionOf } from '../shared/tab-folder.ts'
import type { MonitorsState } from './state.ts'

export const log = logger('monitors')
const PROPOSALS_FIRST_MS = 8000

export type World = {
  api: Caller
  tabFolder: (layout: string) => Promise<string>
  setFromPrs: (on: boolean) => Promise<Result>
  dontAskStop: () => Promise<Result>
  // Opens a link.
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  agents: () => Agent[] | null
  // Waits for dominusd's first list of agents (or gives up), so a panel
  // opened on a proposal finds its monitor rather than a stand-in row.
  agentsFirst: () => Promise<unknown>
  // Every proposal whole, hand-backs too, as dominusd last read them;
  // proposalsFirst waits for its first answer, proposalsFetch asks again now.
  proposals: () => Proposal[]
  proposalsFirst: () => Promise<unknown>
  proposalsFetch: () => Promise<void>
  // Why there's no list of proposals yet, '' once there is.
  proposalsError: () => string
  approvals: ApprovalsWorld
  go: (a: Reachable, layout: string) => Promise<Shown>
  settings: () => Settings
  // dominusd writes it as it starts PR monitors; Running shows each one's options.
  attachedFile: string
  now: () => number
}

export type ViewIo = { draw: () => void; quit: () => void; outside: (cmd: string, args: string[]) => SpawnSyncReturns<Buffer> }

export type Io = World & ViewIo

export const world = (runner: Runner = run, api: Caller = apiCaller(), feed = agentsFeed(), records = proposalRecords(api, () => feed.rev('/v1/proposals'), readProposals)): World => ({
  api,
  tabFolder: layout =>
    tabFolder({
      run: runner,
      socket: TABS_SOCKET,
      session: tabSessionOf(layout),
      fallback: '',
      failed: why => log.warn('tab folder unreadable', why),
    }),
  setFromPrs: on => changeSettings(api, { 'monitors.pipelines.fromPrs': on }),
  dontAskStop: () => changeSettings(api, { 'hub.askStopMonitor': false }),
  spawn,
  agents: feed,
  agentsFirst: () => feed.first(),
  proposals: records.list,
  // As long as a client waits for dominusd to start (core/api.ts), and the
  // read after.
  proposalsFirst: () => records.first(PROPOSALS_FIRST_MS),
  proposalsFetch: records.fetch,
  proposalsError: records.error,
  approvals: approvalsWorld(),
  go,
  settings: loadSettings,
  attachedFile: attachedFile(),
  now: Date.now,
})

// work: the monitors being started, which closing waits for. panel: the
// approvals panel's effects, made once per panel opened.
export type Ctx = {
  s: MonitorsState
  io: Io
  layout: string
  work: Work
  panel: { ap: ApprovalsState; fx: ApprovalsEffects } | null
}
