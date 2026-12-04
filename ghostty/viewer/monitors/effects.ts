// Everything the Monitors popup does to the world. Each view's own effects
// are in its folder (running/, prs/, pipes/, logs/); what the approvals panel
// asks is viewer/approvals/effects.ts's to do. monitorsEffects() takes the
// world, so tests hand it fakes.

import { workSet } from '../../core/work.ts'
import { t } from '../../core/text.ts'
import { type ApprovalsEffects, approvalEffects } from '../approvals/effects.ts'
import { openLink } from '../../core/links.ts'
import { configuredHosts, readCache, writeCache } from '../../services/monitors/cache.ts'
import { readLogsWorld, startLogs } from './logs/effects.ts'
import { refreshPipes, runGate, setFromPrs, watchPipe } from './pipes/effects.ts'
import { readAttached } from '../../services/monitors/attach.ts'
import { findClones, startAll } from './prs/effects.ts'
import { openSession, stopOne } from './running/effects.ts'
import { type Act, type MonitorsState, panelEmptied, panelRow, setAgents, setHosts, setProposals } from './state.ts'
import { type Ctx, type Io, log } from './world.ts'

export { type ViewIo, type World, world } from './world.ts'

export type MonitorsEffects = {
  load: () => void
  // Runs once, after the first draw.
  findClones: () => void
  agents: () => void
  proposals: () => void
  closeWhenDone: () => void
  // Then the pipelines, which need the PR list.
  refresh: () => Promise<void>
  refreshPipes: () => Promise<void>
  readLogsWorld: () => Promise<void>
  run: (act: Act) => Promise<void>
  // Agents being started, which closing waits for.
  busy: () => boolean
  settled: () => Promise<void>
}

export type EffectsOptions = { layout?: string }

const sameHost = (a: { forge: string; host: string }, b: { forge: string; host: string }): boolean => a.forge === b.forge && a.host === b.host

function load(c: Ctx): void {
  const { s, io } = c
  const { prs, pipes } = readCache(io.cacheFile)
  const want = configuredHosts(io.settings())
  setHosts(s, prs)
  s.hosts = s.hosts.filter(h => want.some(w => sameHost(w, h)))
  s.pipes.hosts = pipes.hosts.filter(h => want.some(w => sameHost(w, h)))
  s.pipes.skipped = pipes.skipped
  s.pipes.dismissed = new Set(pipes.dismissed)
  s.attached = readAttached(io.attachedFile, log)
  agents(c)
  proposals(c)
}

function agents({ s, io }: Ctx): void {
  const list = io.agents()
  if (list) setAgents(s, list)
}

const proposals = ({ s, io }: Ctx): void => setProposals(s, io.proposals())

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

// One fetch at a time; one asked for meanwhile runs once it's done, as
// refreshPipes does.
async function refresh(c: Ctx): Promise<void> {
  const { s, io } = c
  if (s.refreshing) {
    c.prsAgain = true
    return
  }
  const want = configuredHosts(io.settings())
  if (!want.length) {
    setHosts(s, [])
    return io.draw()
  }
  s.refreshing = true
  io.draw()
  const started = io.now()
  // A fetch that throws mustn't leave it refreshing, which would stop every
  // later one.
  try {
    const results = await Promise.all(want.map(w => io.forge.fetch(w.forge, w.host, s.hosts.find(h => sameHost(h, w)))))
    setHosts(s, results)
    writeCache(io.cacheFile, s)
    log.debug('prs refreshed', { ms: io.now() - started, hosts: results.length, ok: results.filter(r => r.ok).length })
  } finally {
    s.refreshing = false
  }
  io.draw()
  if (c.prsAgain) {
    c.prsAgain = false
    return refresh(c)
  }
  await refreshPipes(c)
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

async function run(c: Ctx, act: Act): Promise<void> {
  if (!act) return
  const { io, work } = c
  if (act.do === 'quit') return io.quit()
  // The panel's effects draw once they're done.
  if (act.do === 'approval') return approvals(c)?.run(act.e)
  if (act.do === 'open') await openSession(c, act.key)
  if (act.do === 'stop') stopOne(c, act.key, act.remember)
  if (act.do === 'browse') browse(c, act.url)
  if (act.do === 'refresh') await refresh(c)
  if (act.do === 'start') await work.track(startAll(c, act.prs, act.options, act.images))
  if (act.do === 'refreshPipes') await refreshPipes(c)
  if (act.do === 'gate') await runGate(c, act.pipe, act.gate)
  if (act.do === 'watchPipe') await work.track(watchPipe(c, act.target))
  if (act.do === 'logs') await work.track(startLogs(c, act.spec))
  if (act.do === 'savePipes') writeCache(io.cacheFile, c.s)
  if (act.do === 'fromPrs') {
    setFromPrs(c, act.on)
    await refreshPipes(c)
  }
  io.draw()
}

export function monitorsEffects(s: MonitorsState, io: Io, { layout = '' }: EffectsOptions = {}): MonitorsEffects {
  const c: Ctx = { s, io, layout, attaching: new Set(), starting: new Set(), work: workSet(), prsAgain: false, pipesAgain: false, panel: null }
  return {
    load: () => load(c),
    findClones: () => findClones(c),
    agents: () => agents(c),
    proposals: () => proposals(c),
    closeWhenDone: () => approvals(c)?.closeWhenDone(),
    busy: c.work.busy,
    settled: c.work.settled,
    refresh: () => refresh(c),
    refreshPipes: () => refreshPipes(c),
    readLogsWorld: () => readLogsWorld(c),
    run: act => run(c, act),
  }
}
