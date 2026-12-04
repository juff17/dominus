// What the Pipelines view does to the world: fetching the pipelines, running
// a gate, starting a pipeline-watch monitor, and the Pipelines-from-PRs
// setting.

import { errorMessage } from '../../../core/log.ts'
import { t } from '../../../core/text.ts'
import { defaultFolder } from '../../../settings/settings.ts'
import { pipeQueries, writeCache } from '../cache.ts'
import { matchTarget } from '../../../services/monitors/rows.ts'
import { allRunning, startedOne } from '../state.ts'
import { type Ctx, log, spawnMonitor, startOnce } from '../world.ts'
import { type Gate, type Pipe, parsePipeTarget, targetLabel } from '../../../services/monitors/pipelines.ts'
import { keptDismissed, keptSkips } from './state.ts'

// One fetch at a time. One asked for meanwhile (a gate just run, the setting
// just changed) isn't dropped: it runs once this one is done, so what's
// shown is never older than what was asked.
export async function refreshPipes(c: Ctx): Promise<void> {
  const { s, io } = c
  const p = s.pipes
  if (p.refreshing) {
    c.pipesAgain = true
    return
  }
  const queries = pipeQueries(io.settings(), s.hosts, allRunning(s), p.fromPrs)
  p.refreshing = true
  io.draw()
  const started = io.now()
  try {
    const results = await Promise.all(queries.map(q => io.pipelines.fetch(q, p.hosts.find(h => h.forge === q.forge && h.host === q.host))))
    p.hosts = results
    p.skipped = keptSkips(results, p.skipped)
    p.dismissed = keptDismissed(results, p.dismissed)
    writeCache(io.cacheFile, s)
    log.debug('pipelines refreshed', { ms: io.now() - started, hosts: results.length, ok: results.filter(r => r.ok).length })
  } finally {
    p.refreshing = false
  }
  io.draw()
  if (c.pipesAgain) {
    c.pipesAgain = false
    await refreshPipes(c)
  }
}

export async function runGate(c: Ctx, pipe: Pipe, gate: Gate): Promise<void> {
  const { s, io } = c
  const words = { job: gate.name, ref: pipe.pr ? pipe.prRef : pipe.ref }
  s.note = { text: t('monitors.pipes.notes.running', words), tone: 'sub' }
  io.draw()
  const r = await io.pipelines.run(pipe, gate)
  if (r.ok) {
    const done = gate.kind === 'deployment' ? 'monitors.pipes.notes.approved' : 'monitors.pipes.notes.ran'
    s.note = { text: t(done, { ...words, env: gate.env }), tone: 'ok' }
  } else if (r.why === 'changed') s.note = { text: t('monitors.pipes.notes.changed', { ...words, why: r.err }), tone: 'warn' }
  else s.note = { text: t('monitors.pipes.notes.failed', { ...words, err: r.err }), tone: 'bad' }
  io.draw()
  await refreshPipes(c)
}

// The project's clone, when one was found, else Settings' Default folder.
function cloneOf(c: Ctx, target: string): string {
  const pt = parsePipeTarget(target)
  if (!pt) return ''
  const project = `/${pt.project.toLowerCase()}`
  const hit = [...c.s.checkouts.entries()].find(([k]) => k.endsWith(project) && (!pt.host || k.startsWith(`${pt.host}/`)))
  return hit?.[1] ?? ''
}

export const watchPipe = (c: Ctx, target: string): Promise<void> => startOnce(c, `pipe:${target}`, () => watchOne(c, target))

async function watchOne(c: Ctx, target: string): Promise<void> {
  const { s, io } = c
  const v = io.settings()
  const pt = parsePipeTarget(target)
  const cwd = cloneOf(c, target) || defaultFolder(v)
  const label = pt ? targetLabel(pt) : target
  s.note = { text: t('monitors.notes.starting', { n: 1 }), tone: 'sub' }
  io.draw()
  const err = await spawnMonitor(
    c,
    {
      kind: 'monitor',
      skill: 'pipe',
      target,
      lines: ['Until: finished'],
      cwd,
      model: v['monitors.pipelines.model'],
      effort: v['monitors.pipelines.effort'],
      mode: 'auto',
    },
    target,
  )
  if (err) {
    s.note = { text: t('monitors.pipes.notes.watchFailed', { target: label, err }), tone: 'bad' }
    return
  }
  startedOne(s, matchTarget(target))
  s.note = { text: t('monitors.pipes.notes.watching', { target: label }), tone: 'ok' }
}

export function setFromPrs({ s, io }: Ctx, on: boolean): void {
  try {
    io.setFromPrs(on)
    log.info('setting changed', { key: 'monitors.pipelines.fromPrs', value: on })
  } catch (err) {
    log.warn('setting not saved', { key: 'monitors.pipelines.fromPrs', err: errorMessage(err) })
    s.note = { text: t('settings.ui.cantSave', { err: errorMessage(err) }), tone: 'bad' }
  }
}
