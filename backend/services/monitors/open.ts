import { join } from 'node:path'
import { agentClients } from '../../agents/clients.ts'
import { CoderId } from '../../agents/coders/coder.ts'
import { readHostJob } from '../../agents/coders/jobs.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { file } from '../../core/contract.ts'
import { CLAUDE_DIR, JOBS_DIR } from '../../core/paths.ts'
import { claimRestart } from '../../agents/respawn.ts'
import { findTranscript, transcriptReader } from '../../agents/tail.ts'
import { disarm, monitorsDir } from './attach.ts'
import { handoffsFile, readHandoffs, recordHandoff } from './handoff.ts'
import { handoffPart } from '../../core/prompts/monitor.ts'
import { typedPart } from '../../settings/prompts.ts'
import { typedTurns } from '../../agents/turns.ts'
import { autoWatcher } from './autowatch.ts'
import { followedShas, savedBase } from './follows.ts'
import { isHiddenRole } from '../../agents/roles.ts'
import { readProposals } from '../../agents/proposals.ts'
import { t } from '../../core/text.ts'
import { type Monitors, monitors } from './model.ts'
import { monitorsWorld } from './monitors-world.ts'
import { redMain } from './red-main.ts'
import { authorLine, authorOf, watchedUrls } from './links.ts'
import type { AgainResult } from '../../agents/holds.ts'
import { type Watching, monitorResumer, resumeArgv, wasCutShort } from './resume.ts'
import { BgWhatKind, type Start } from '../../agents/start.ts'
import { type CleanupDeps, POLL_TICK_MS, closeEnded, watchMerges } from './cleanup-jobs.ts'
import { load as settings } from '../../settings/settings.ts'
import type { Context } from '../../server/context.ts'
import { forgeCall } from '../../clients/forge/call.ts'
import type { Events, Module } from '../../server/module.ts'
import { dropNote, readNotes, writeNote } from '../workspace/public.ts'
import { loginId } from '../../core/login-id.ts'

const WATCH_PIPELINES_MS = 2 * 60_000
const WATCH_MAIN_MS = 5 * 60_000

export function openMonitors(ctx: Context, deps: CleanupDeps): Partial<Module> & { monitors: Monitors } {
  const { prs, close } = deps
  const projects = join(CLAUDE_DIR, 'projects')
  const log = logger('monitors')
  const { start } = agentClients(log)
  const authorLinesOf = async (url: string, openedBy?: string): Promise<string> => {
    const a = authorOf(url, ctx.agents(), prs.listedPrsOf, openedBy)
    const handoffs = readHandoffs(url, handoffsFile(), log)
    if (!a) return handoffPart(handoffs, [])
    const transcript = findTranscript(projects, { sessionId: a.id, cwd: a.cwd, coder: a.coder })
    const said = transcript ? (await typedTurns(transcript, a.cwd, a.coder)).map(typedPart) : []
    return [authorLine(a, transcript), handoffPart(handoffs, said)].filter(Boolean).join('\n')
  }
  const m = monitors(monitorsWorld(start), () => ctx.agents(), readProposals, authorLinesOf)
  m.findClones()
  const resumer = resumeMonitors(ctx, start, log)
  const watcher = autoWatcher({
    settings,
    hosts: () => m.data.hosts,
    refreshPrs: m.refreshPrs,
    running: m.running,
    babysitting: m.babysitting,
    monitorDue: m.monitorDue,
    followed: () => followedShas(Date.now()),
    baseOf: savedBase,
    checkouts: () => m.data.checkouts,
    call: forgeCall(),
    watch: url => m.watchPipe(url, { auto: true }),
    file: join(monitorsDir(), 'autowatch.json'),
    now: Date.now,
    log,
  })
  const main = redMain({
    settings,
    hosts: () => m.data.hosts,
    checkouts: () => m.data.checkouts,
    call: forgeCall(),
    note: (title, message, url) => writeNote(title, message, { session: '', pane: '', pid: process.pid }, { url, isKept: true }).file,
    dropNote: id => void (readNotes().some(n => n.file === id) && dropNote(id)),
    file: join(monitorsDir(), 'red-main.json'),
    now: Date.now,
    log,
  })
  const onOpened = async ({ id, forge, url, ...pr }: Events['pr opened']): Promise<void> => {
    await m.startOpened({ ...pr, forge, url }).catch(err => log.error('opened pr monitor not started', { id: url, err: errorMessage(err) }))
    log.info('prs read after open', { id, forge })
    await m.refreshForge(forge).catch(err => log.warn('prs not read after open', { id, forge, err: errorMessage(err) }))
  }
  return {
    monitors: m,
    jobs: [
      { name: 'read prs', everyMs: POLL_TICK_MS, run: m.poll },
      ...watchMerges(ctx, m, deps, log),
      ...closeEnded(ctx, m, close, log),
      { name: 'resume monitors', everyMs: POLL_TICK_MS, run: resumer.step },
      { name: 'watch own pipelines', everyMs: WATCH_PIPELINES_MS, run: watcher.look },
      { name: 'watch main', everyMs: WATCH_MAIN_MS, run: main.look },
    ],
    on: [
      {
        'approval settled': ({ id, kind, handoff, retriedJob }) => {
          if (retriedJob) void m.jobRetried(retriedJob).then(ctx.publish).catch(err => log.warn('pipeline not read after an action', { id, err: errorMessage(err) }))
          if (!handoff) return
          recordHandoff(handoff.url, handoff.handoff, Date.now(), handoffsFile(), log)
          log.info('handoff saved', { id, kind, chars: handoff.handoff.text.length })
        },
        'pr opened': pr => void onOpened(pr),
        'agent closed': a => disarm(m.data, watchedUrls(a), a.lastWatch?.endedAt ?? Date.now(), log),
      },
      { 'agent closed': a => resumer.closed(a.id) },
    ],
  }
}

function resumeMonitors(ctx: Context, start: Start, log: ReturnType<typeof logger>): ReturnType<typeof monitorResumer> {
  const transcripts = transcriptReader(join(CLAUDE_DIR, 'projects'))
  const resume = async (id: string, s: Watching): Promise<string> => {
    const plan = { coder: CoderId.Claude, cwd: s.cwd, name: s.title, argv: resumeArgv(id, s.monitors) }
    const again = async (): Promise<AgainResult> => {
      const err = await resume(id, s)
      return { isOk: !err, message: err || t('monitors.notes.resumed', { title: s.title }) }
    }
    return (await start(plan, s.cwd, { id, kind: BgWhatKind.Monitor, title: s.title, isAuto: true, again, fields: { resumed: true } })).err
  }
  return monitorResumer({
    agents: () => ctx.state()?.agents.filter(a => !isHiddenRole(a.role)) ?? null,
    login: loginId(file('login')),
    isOn: () => settings()['hub.restartStopped'],
    claim: jobId => void claimRestart(file('restarted'), jobId),
    wasCutShort: (id, s) => (s.coder ? !readHostJob(JOBS_DIR, s.jobId, log)?.stoppedByUser : wasCutShort(Object.values(transcripts.read({ sessionId: id, cwd: s.cwd }).monitors))),
    resume,
    note: (title, message, session) => void writeNote(title, message, { session, pane: '', pid: process.pid }),
    file: join(monitorsDir(), 'running.json'),
    now: Date.now,
    log,
  })
}
