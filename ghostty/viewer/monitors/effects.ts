// Everything the Monitors popup does to the world. The PR and pipeline lists
// are dominusd's (services/monitors/model.ts), read and refreshed through its
// API, and so is every monitor started or stopped here; each answer becomes
// the footer's note. What the approvals panel asks is
// viewer/approvals/effects.ts's to do. monitorsEffects() takes the world, so
// tests hand it fakes.

import { openLink } from '../../core/links.ts'
import { t } from '../../core/text.ts'
import { workSet } from '../../core/work.ts'
import { defaultFolder } from '../../settings/settings.ts'
import { readAttached } from '../../services/monitors/attach.ts'
import {
  dismissOverApi,
  pipesOverApi,
  prsOverApi,
  runGateOverApi,
  skipGateOverApi,
  sourcesOverApi,
  startLogsOverApi,
  startPrsOverApi,
  stopOverApi,
  watchPipeOverApi,
} from '../../services/monitors/client.ts'
import type { AttachOptions } from '../../services/monitors/attach.ts'
import type { Pr } from '../../services/monitors/forge.ts'
import { type LogsSpec, logsName } from '../../services/monitors/logs.ts'
import { type Gate, type Pipe, gateKey } from '../../services/monitors/pipelines.ts'
import { matchName, matchTarget } from '../../services/monitors/rows.ts'
import type { Result } from '../../services/result.ts'
import type { Image } from '../../core/images.ts'
import { type ApprovalsEffects, approvalEffects } from '../approvals/effects.ts'
import { noteOf } from '../shared/note.ts'
import { setWorld } from './logs/state.ts'
import { type Act, type MonitorsState, allRunning, panelEmptied, panelRow, setAgents, setHosts, setProposals, started, startedOne } from './state.ts'
import { type Ctx, type Io, log } from './world.ts'

export { type ViewIo, type World, world } from './world.ts'

export type MonitorsEffects = {
  // The PR and pipeline lists as dominusd last fetched them; resolves once
  // they're shown.
  load: () => Promise<void>
  // Resolves once dominusd's first agents are in (or it didn't answer).
  ready: () => Promise<void>
  agents: () => void
  proposals: () => void
  closeWhenDone: () => void
  // Fetches the PRs, then the pipelines, which need them.
  refresh: () => Promise<void>
  refreshPipes: () => Promise<void>
  readLogsWorld: () => Promise<void>
  run: (act: Act) => Promise<void>
  // Monitors being started, which closing waits for.
  busy: () => boolean
  settled: () => Promise<void>
}

export type EffectsOptions = { layout?: string }

// With the attach records dominusd keeps beside them: a PR monitor started
// from the desktop or the tray while this is open shows its options too.
function agents(c: Ctx): void {
  const list = c.io.agents()
  if (list) setAgents(c.s, list)
  readAttachedInto(c)
}

const proposals = ({ s, io }: Ctx): void => setProposals(s, io.proposals())

function readAttachedInto({ s, io }: Ctx): void {
  s.attached = readAttached(io.attachedFile, log)
}

// Counts the fetches under way, so two at once don't clear `refreshing`
// while one still runs.
type Fetching = { prs: number; pipes: number }

async function pullPrs(c: Ctx, f: Fetching, refresh: boolean): Promise<boolean> {
  const { s, io } = c
  f.prs++
  s.refreshing = refresh || s.refreshing
  try {
    const r = await prsOverApi(io.api, refresh)
    if (!r.isOk || !r.data) {
      s.note = noteOf(r)
      return false
    }
    setHosts(s, r.data.hosts)
    s.checkouts = r.data.checkouts
    return true
  } finally {
    f.prs--
    s.refreshing = f.prs > 0 && s.refreshing
  }
}

async function pullPipes(c: Ctx, f: Fetching, refresh: boolean): Promise<void> {
  const { s, io } = c
  const p = s.pipes
  f.pipes++
  p.refreshing = refresh || p.refreshing
  io.draw()
  try {
    const r = await pipesOverApi(io.api, refresh)
    if (!r.isOk || !r.data) {
      s.note = noteOf(r)
      return
    }
    p.hosts = r.data.hosts
    p.skipped = r.data.skipped
    p.dismissed = r.data.dismissed
  } finally {
    f.pipes--
    p.refreshing = f.pipes > 0 && p.refreshing
    io.draw()
  }
}

async function load(c: Ctx, f: Fetching): Promise<void> {
  readAttachedInto(c)
  agents(c)
  void c.io.proposalsFirst().then(() => {
    proposals(c)
    c.io.draw()
  })
  if (await pullPrs(c, f, false)) await pullPipes(c, f, false)
  c.io.draw()
}

async function refresh(c: Ctx, f: Fetching): Promise<void> {
  c.s.refreshing = true
  c.io.draw()
  const fetched = await pullPrs(c, f, true)
  c.io.draw()
  if (fetched) await pullPipes(c, f, true)
}

// They read the proposals themselves rather than through setProposals, which
// would count the one just settled as replaced.
function approvals(c: Ctx): ApprovalsEffects | null {
  const { s, io } = c
  const panel = s.panel
  if (!panel) return null
  if (c.panel?.ap === panel.ap) return c.panel.fx
  const fx = approvalEffects(panel.ap, {
    ...io.approvals,
    proposals: () => {
      s.proposals = io.proposals()
      return panelRow(s)?.waits ?? []
    },
    fetch: io.proposalsFetch,
    agents: () => s.agents,
    go: a => io.go(a, c.layout),
    draw: io.draw,
    quit: io.quit,
    emptied: () => panelEmptied(s),
    outside: io.outside,
  })
  c.panel = { ap: panel.ap, fx }
  return fx
}

function browse({ s, io }: Ctx, url: string): void {
  openLink(
    {
      spawn: io.spawn,
      log,
      opened: () => {
        s.note = { text: t('monitors.notes.opened', { url }), tone: 'ok' }
      },
      failed: () => {
        s.note = { text: t('monitors.notes.noOpener', { url }), tone: 'bad' }
        io.draw()
      },
    },
    url,
  )
}

const rowOf = (c: Ctx, key: string) => allRunning(c.s).find(r => r.key === key) ?? null

async function openSession(c: Ctx, key: string): Promise<void> {
  const r = rowOf(c, key)
  if (!r) return
  const went = await c.io.go(r.m.agent, c.layout)
  log.info('monitor session opened', { id: r.m.agent.id, ok: went.ok, ...(went.ok ? {} : { err: went.message }) })
  if (went.ok) return c.io.quit()
  c.s.note = { text: went.message, tone: 'bad' }
}

async function stopOne(c: Ctx, key: string, remember: boolean): Promise<void> {
  const { s, io } = c
  const r = rowOf(c, key)
  if (!r) return
  if (remember) {
    const kept = await io.dontAskStop()
    if (kept.isOk) s.options.askStop = false
    else log.warn('setting not saved', { key: 'hub.askStopMonitor', err: kept.message })
  }
  s.note = noteOf(await stopOverApi(io.api, r.m.key))
}

// A note says it's under way while dominusd starts it; one that started
// goes to Running, where it shows once it's listed.
async function starting(c: Ctx, n: number, start: () => Promise<Result>, then: () => void): Promise<void> {
  const { s, io } = c
  s.note = { text: t('monitors.notes.starting', { n }), tone: 'sub' }
  io.draw()
  const r = await start()
  s.note = noteOf(r)
  if (r.isOk && r.tone !== 'info') then()
}

function startPrs(c: Ctx, prs: readonly Pr[], o: AttachOptions, images: readonly Image[]): Promise<void> {
  return starting(
    c,
    prs.length,
    () => startPrsOverApi(c.io.api, prs, o, images),
    () => {
      readAttachedInto(c)
      started(
        c.s,
        prs.map(p => p.url),
      )
    },
  )
}

const watchPipe = (c: Ctx, target: string): Promise<void> =>
  starting(
    c,
    1,
    () => watchPipeOverApi(c.io.api, target),
    () => startedOne(c.s, matchTarget(target)),
  )

function startLogs(c: Ctx, spec: LogsSpec): Promise<void> {
  const l = c.s.logs
  return starting(
    c,
    1,
    () => startLogsOverApi(c.io.api, spec),
    () => {
      l.task = ''
      delete l.at
      delete l.images
      startedOne(c.s, matchName(logsName(spec.env)))
    },
  )
}

// dominusd fetches the pipelines again before it answers.
async function runGate(c: Ctx, f: Fetching, pipe: Pipe, gate: Gate): Promise<void> {
  const { s, io } = c
  s.note = { text: t('monitors.pipes.notes.running', { job: gate.name, ref: pipe.pr ? pipe.prRef : pipe.ref }), tone: 'sub' }
  io.draw()
  try {
    const r = await runGateOverApi(io.api, pipe, gate)
    s.note = noteOf(r)
    await pullPipes(c, f, false)
  } finally {
    s.pipes.running.delete(gateKey(pipe, gate))
  }
}

// The key already hid it here; a failure to keep it says so.
async function kept(c: Ctx, r: Promise<Result>): Promise<void> {
  const done = await r
  if (!done.isOk) c.s.note = noteOf(done)
}

// One read at a time: the view asks again every few seconds until one works.
let readingLogs = false

async function readLogsWorld(c: Ctx): Promise<void> {
  if (readingLogs) return
  readingLogs = true
  try {
    await readLogsOnce(c)
  } finally {
    readingLogs = false
  }
}

async function readLogsOnce({ s, io, layout }: Ctx): Promise<void> {
  const ms = io.now()
  const folder = (await io.tabFolder(layout)) || defaultFolder(io.settings())
  const r = await sourcesOverApi(io.api, folder)
  if (!r.isOk || !r.data) {
    // Read again every few seconds until one works: said where it's needed,
    // in Logs, rather than over every other view's note.
    const note = noteOf(r)
    if (s.view === 'logs') s.note = note
    log.debug('logs world not read', { path: folder, err: note.text })
    return io.draw()
  }
  setWorld(s.logs, r.data, folder)
  log.debug('logs world read', { ms: io.now() - ms, path: folder, blocked: r.data })
  io.draw()
}

async function setFromPrs({ s, io }: Ctx, on: boolean): Promise<void> {
  const r = await io.setFromPrs(on)
  if (r.isOk) return log.info('setting changed', { key: 'monitors.pipelines.fromPrs', value: on })
  log.warn('setting not saved', { key: 'monitors.pipelines.fromPrs', err: r.message })
  // As it was: the list would hide PR pipelines dominusd still fetches.
  s.pipes.fromPrs = !on
  s.note = { text: t('settings.ui.cantSave', { err: r.message }), tone: 'bad' }
  io.draw()
}

async function run(c: Ctx, f: Fetching, act: Act): Promise<void> {
  if (!act) return
  const { io, work } = c
  if (act.do === 'quit') return io.quit()
  // The panel's effects draw once they're done.
  if (act.do === 'approval') return approvals(c)?.run(act.e)
  if (act.do === 'open') await openSession(c, act.key)
  if (act.do === 'stop') await stopOne(c, act.key, act.remember)
  if (act.do === 'browse') browse(c, act.url)
  if (act.do === 'refresh') await refresh(c, f)
  if (act.do === 'start') await work.track(startPrs(c, act.prs, act.options, act.images))
  if (act.do === 'refreshPipes') await pullPipes(c, f, true)
  if (act.do === 'gate') await runGate(c, f, act.pipe, act.gate)
  if (act.do === 'watchPipe') await work.track(watchPipe(c, act.target))
  if (act.do === 'logs') await work.track(startLogs(c, act.spec))
  // The key hid it here at once; dominusd's list is read once it answered,
  // so one it refused shows again, and a read that left before the skip
  // landed doesn't bring back one it took.
  if (act.do === 'skipGate') {
    await kept(c, skipGateOverApi(io.api, act.pipe, act.gate))
    await pullPipes(c, f, false)
  }
  if (act.do === 'dismissPipe') {
    await kept(c, dismissOverApi(io.api, act.key, act.on))
    await pullPipes(c, f, false)
  }
  if (act.do === 'fromPrs') {
    await setFromPrs(c, act.on)
    await pullPipes(c, f, true)
  }
  io.draw()
}

export function monitorsEffects(s: MonitorsState, io: Io, { layout = '' }: EffectsOptions = {}): MonitorsEffects {
  const c: Ctx = { s, io, layout, work: workSet(), panel: null }
  const f: Fetching = { prs: 0, pipes: 0 }
  return {
    load: () => load(c, f),
    ready: async () => {
      await Promise.all([io.agentsFirst(), io.proposalsFirst()])
      agents(c)
      proposals(c)
    },
    agents: () => agents(c),
    proposals: () => proposals(c),
    closeWhenDone: () => approvals(c)?.closeWhenDone(),
    busy: c.work.busy,
    settled: c.work.settled,
    refresh: () => refresh(c, f),
    refreshPipes: () => pullPipes(c, f, true),
    readLogsWorld: () => readLogsWorld(c),
    run: act => run(c, f, act),
  }
}
