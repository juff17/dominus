import { join } from 'node:path'
import { randomInt } from 'node:crypto'
import type { Agent } from '../../agents/classify.ts'
import { CoderId } from '../../agents/coders/coder.ts'
import { type AgainResult, heldStarts } from '../../agents/holds.ts'
import { findTranscript } from '../../agents/tail.ts'
import { isTrusted } from '../../agents/trust.ts'
import { claimRestart, restartedDir } from '../../agents/respawn.ts'
import { readTextFile, writeAtomic } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { CLAUDE_DIR, RUN, bin, expandHome, hasClaude, stable } from '../../core/paths.ts'
import { run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import type { AgentServices } from '../../agents/control.ts'
import { type ChatService, chatService } from './chat.ts'
import { type LogHub, logHub } from './hub.ts'
import { type ReportBook, reportBook } from './reports.ts'
import { centerDir } from './store.ts'
import { type WatcherService, watcherService } from './watchers.ts'
import { TIMING } from './world.ts'
import type { Result } from '../../core/result.ts'
import { startStream } from './watch/logs-stream.ts'
import { defaultFolder, load as settings } from '../../settings/settings.ts'
import { type ActionResult, type Context, actionBody } from '../../server/context.ts'
import { transcriptPage } from '../../agents/turns.ts'
import { LogsRole } from '../../agents/shared-settings.ts'
import { type Module, resource } from '../../server/module.ts'
import type { Job } from '../../core/jobs.ts'
import { dropNote, editNote, writeNote } from '../workspace/public.ts'
import { loginId } from '../../core/login-id.ts'

const STEP_MS = 2000
const TURNS_READ = 200
const GATHER_MS = 3000
export type Logs = { hub: LogHub; chats: ChatService; watchers: WatcherService; reports: ReportBook }

const picked = (v: string, fallback: string): string => (v === 'default' ? fallback : v)
const started = (r: Result<{ name: string; jobId?: string; isHeld?: boolean }>): ActionResult => ({ ...actionBody(r), ...(r.data?.jobId ? { jobId: r.data.jobId } : {}), ...(r.data?.isHeld ? { isHeld: true } : {}) })
const isAntigravity = (sessionId: string): boolean => sessionId !== '' && findTranscript(join(CLAUDE_DIR, 'projects'), { sessionId, cwd: '', coder: CoderId.Antigravity }) !== null
const holdKey = (id: string): string => `log watcher ${id}`

export type LogsNeeds = {
  agents: Pick<AgentServices, 'start' | 'restart' | 'close'>
  isCut: (session: string) => boolean
}

export function openLogs(ctx: Context, { agents: svc, isCut }: LogsNeeds): Partial<Module> & { logs: Logs } {
  const log = logger('logs')
  const codeFolder = (): string | null => {
    const set = settings()['general.folder']
    return set ? expandHome(set) : null
  }
  const pace = Number(process.env.DOMINUS_LOGS_PACE) || 1
  const timing = { ...(Object.fromEntries(Object.entries(TIMING).map(([k, v]) => [k, Math.max(10, Math.round(v * pace))])) as typeof TIMING), search: TIMING.search }
  const hub = logHub({ run, start: startStream, now: Date.now, log, kubeconfig: () => expandHome(settings()['monitors.logs.kubeconfig']), contexts: () => settings()['logs.contexts'], timing }, codeFolder)
  const listed = (): Agent[] | null => {
    const st = ctx.state()
    return st?.isListed ? st.agents : null
  }
  const noClaude = (): ActionResult => {
    log.warn('logs agent not started', { reason: 'claude not found' })
    return { isOk: false, message: t('logs.noClaude') }
  }
  const chats = chatService({
    hub,
    agents: listed,
    start: async (env, again) => {
      if (!hasClaude()) return noClaude()
      const v = settings()
      return started(await svc.start({ kind: 'logs', role: LogsRole.Chat, cwd: defaultFolder(), name: `${env} logs`.slice(0, 60), model: v['newAgent.task.model'], effort: v['newAgent.task.effort'], hook: stable(bin('dominus-logs-context')), gate: stable(bin('dominus-logs-gate')) }, again))
    },
    restart: async a => ({ ...actionBody(await svc.restart(a)), jobId: a.jobId ?? '' }),
    turnsOf: a => [...transcriptPage(a, null, TURNS_READ).turns].reverse(),
    now: Date.now,
    log,
  })
  const reports = reportBook({
    now: Date.now,
    log,
    note: r => {
      const x = watchers.get(r.watcherId)
      return writeNote(r.title, r.why, { session: x?.session ?? '', pane: '', pid: process.pid }, { detail: r.next }).file
    },
    editNote: (id, r) => editNote(id, r.title, r.why, r.next),
    dropNote: id => {
      dropNote(id)
      ctx.publish()
    },
  })
  const loginFile = join(centerDir(), 'login')
  const login = loginId(join(RUN, 'login'))
  const isNewLogin = readTextFile(loginFile)?.trim() !== login
  const nameOf = (x: { name: string }): string => `watch ${x.name}`.slice(0, 60)
  const begin = async (x: { id: string; name: string; cwd: string }, prompt: string, again: () => Promise<AgainResult>, resume?: string): Promise<ActionResult> => {
    if (!hasClaude()) return noClaude()
    const v = settings()
    return started(await svc.start({ kind: 'logs', role: LogsRole.Watcher, cwd: x.cwd, name: nameOf(x), model: picked(v['newAgent.logs.model'], 'haiku'), effort: picked(v['newAgent.logs.effort'], 'low'), prompt, command: waitCommand(x.id), gate: stable(bin('dominus-logs-gate')), ...(resume ? { resume } : {}) }, again, holdKey(x.id)))
  }
  const watchers = watcherService({
    hub,
    reports,
    agents: listed,
    start: begin,
    resume: (x, prompt, again) => begin(x, prompt, again, x.session || x.jobId),
    isAntigravity,
    dropHold: x => heldStarts.drop(`${holdKey(x.id)}\n${nameOf(x)}`),
    isHeld: x => heldStarts.waiting(`${holdKey(x.id)}\n${nameOf(x)}`) !== null,
    isTrusted: dir => isTrusted(dir),
    close: async a => actionBody(await svc.close(a, '')),
    note: (x, title, message) => {
      const { file } = writeNote(title, message, { session: x.session, pane: '', pid: process.pid })
      ctx.publish()
      return file
    },
    dropNote: id => {
      dropNote(id)
      ctx.publish()
    },
    command: waitCommand,
    folder: () => defaultFolder(),
    limit: () => settings()['logs.maxWatchers'],
    timing: () => ({ gather: Math.max(10, GATHER_MS * pace), hush: settings()['logger.dedup'] * 1000, flood: settings()['logger.floodLimit'] }),
    isNewLogin,
    isCut,
    resumesAfterRestart: () => settings()['hub.restartStopped'],
    claim: jobId => void claimRestart(restartedDir(RUN), jobId),
    now: Date.now,
    random: () => randomInt(36 ** 4, 36 ** 5).toString(36),
    log,
  })
  if (isNewLogin) {
    try {
      writeAtomic(loginFile, `${login}\n`)
    } catch (err) {
      log.warn('login not written', { path: loginFile, err: errorMessage(err) })
    }
  }
  const jobs: Job[] = [
    {
      name: 'check log watchers',
      everyMs: Math.max(100, STEP_MS * pace),
      run: async () => {
        chats.settle()
        await watchers.step()
      },
    },
  ]
  const resources = [
    resource('/v1/logs/chats', () => chats.version()),
    resource('/v1/logs/comments', () => chats.version()),
    resource('/v1/watchers', () => [watchers.version(), reports.version(), settings()['logs.maxWatchers']]),
    resource('/v1/reports', () => reports.version()),
  ]
  return { logs: { hub, chats, watchers, reports }, jobs, resources, on: [{ 'agent closed': a => watchers.closed(a.id, a.jobId) }] }
}

const waitCommand = (id: string): string => `${stable(bin('dominus-watch-logs'))} hub ${id}`
