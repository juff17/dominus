// What the Logs form does to the world: reading what it can watch from, for
// the tab's folder, and starting a log-watcher monitor.

import { t } from '../../../core/text.ts'
import { defaultFolder } from '../../../settings/settings.ts'
import { matchName } from '../../../services/monitors/rows.ts'
import { startedOne } from '../state.ts'
import { type Ctx, log, spawnMonitor, startOnce } from '../world.ts'
import { type LogsSpec, WATCH_FOR_LABEL, logsLines, logsName } from '../../../services/monitors/logs.ts'
import { setWorld } from './state.ts'

export async function readLogsWorld({ s, io, layout }: Ctx): Promise<void> {
  const ms = io.now()
  const folder = (await io.tabFolder(layout)) || defaultFolder(io.settings())
  const blocked = io.sources(folder)
  setWorld(s.logs, blocked, folder)
  log.debug('logs world read', { ms: io.now() - ms, path: folder, blocked })
  io.draw()
}

export const startLogs = (c: Ctx, spec: LogsSpec): Promise<void> => startOnce(c, `logs:${logsName(spec.env)}`, () => startOne(c, spec))

async function startOne(c: Ctx, spec: LogsSpec): Promise<void> {
  const { s, io } = c
  const v = io.settings()
  const name = logsName(spec.env)
  s.note = { text: t('monitors.notes.starting', { n: 1 }), tone: 'sub' }
  io.draw()
  const err = await spawnMonitor(
    c,
    {
      kind: 'monitor',
      skill: 'logs',
      target: '',
      lines: logsLines(spec),
      ...(spec.images?.length ? { images: spec.images } : {}),
      typed: { label: WATCH_FOR_LABEL, text: spec.watchFor },
      name,
      cwd: spec.folder,
      model: spec.model,
      effort: spec.effort,
      mode: v['newAgent.logs.mode'],
      chrome: v['newAgent.logs.chrome'] === 'on',
    },
    spec.env,
    { path: spec.folder, source: spec.source, level: spec.level, for: spec.for, protected: spec.protected },
  )
  if (err) {
    s.note = { text: t('monitors.logs.notes.startFailed', { env: spec.env, err }), tone: 'bad' }
    return
  }
  s.logs.task = ''
  delete s.logs.at
  delete s.logs.images
  startedOne(s, matchName(name))
  s.note = { text: t('monitors.logs.notes.started', { env: spec.env }), tone: 'ok' }
}
