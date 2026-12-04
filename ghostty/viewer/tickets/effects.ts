// Everything the Tickets popup does to the world. The board, its setup and
// each ticket's agents are dominusd's (services/tickets/effects.ts), read and
// acted on through its API (services/tickets/client.ts), and each answer
// becomes the footer's note. Opening a ticket, going to its agent, opening
// Settings and editing .env are this terminal's, so they're done here.
// ticketsEffects() takes the world, so tests hand it fakes.

import { type ChildProcess, type SpawnOptions, type SpawnSyncReturns, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import type { Role } from '../../agents/launch.ts'
import { editorCommand } from '../../core/editor.ts'
import { openLink } from '../../core/links.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { bin } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import { workSet } from '../../core/work.ts'
import { agentsFeed } from '../../services/feed.ts'
import { type Reachable, type Shown, go } from '../../services/navigate.ts'
import { type Caller, apiCaller } from '../../services/remote.ts'
import type { Result } from '../../services/result.ts'
import { type Act, type TicketsState, screenFor } from '../../services/tickets/board.ts'
import { applyTickets, boardsOverApi, pickOverApi, refreshOverApi, startOverApi, ticketsOverApi } from '../../services/tickets/client.ts'
import type { BoardChoice, Ticket } from '../../services/tickets/tracker.ts'
import type { Note } from '../shared/note.ts'
import { envFile } from '../../settings/env.ts'

const log = logger('tickets')

export type World = {
  api: Caller
  agents: () => Agent[] | null
  go: (a: Reachable, layout: string) => Promise<Shown>
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  envFile: string
}

// outside runs a program on the whole terminal ($EDITOR on .env).
export type ViewIo = { draw: () => void; quit: () => void; outside: (cmd: string, args: string[]) => SpawnSyncReturns<Buffer> }
export type Where = { client: string; layout: string }

export const world = (): World => ({ api: apiCaller(), agents: agentsFeed(), go, spawn, envFile: envFile() })

// What a start says while it's under way is the working tone.
const NOTE_TONE = { ok: 'ok', warn: 'warn', bad: 'bad', info: 'working' } as const
const noteOf = (r: Result): Note => ({ text: r.message, tone: NOTE_TONE[r.tone] })

export function ticketsEffects(s: TicketsState, io: World & ViewIo, where: Where) {
  // Reads the board as dominusd has it now; a failure is the footer's.
  async function pull(): Promise<boolean> {
    const r = await ticketsOverApi(io.api)
    if (!r.isOk || !r.data) {
      s.note = noteOf(r)
      io.draw()
      return false
    }
    applyTickets(s, r.data)
    io.draw()
    return true
  }

  // dominusd fetches the board, or checks the setup while something is
  // missing, and answers once it's done.
  async function refresh(fresh: boolean): Promise<void> {
    if (s.board || s.screen === 'board') s.fetch = { ...s.fetch, state: 'loading' }
    else s.setup = { ...s.setup, check: { state: 'running' } }
    io.draw()
    const r = await refreshOverApi(io.api, fresh)
    // Its board, or what the check found, says the rest.
    if (!r.isOk && (r.code === 'down' || r.code === 'unreachable' || !s.board)) s.note = noteOf(r)
    if (!(await pull()) && s.fetch.state === 'loading') s.fetch = { ...s.fetch, state: 'idle' }
    io.draw()
  }

  async function search(query: string): Promise<void> {
    const r = await boardsOverApi(io.api, query)
    const p = s.picker
    if (!p || p.searched !== query) return
    if (r.isOk && r.data) Object.assign(p, { state: 'ok', boards: r.data, sel: 0, err: undefined, why: undefined })
    else Object.assign(p, { state: 'failed', boards: [], err: r.message, why: undefined })
    io.draw()
  }

  async function pick(board: BoardChoice): Promise<void> {
    s.note = { text: t('tickets.notes.boardPicked', { name: board.name }), tone: 'working' }
    io.draw()
    const r = await pickOverApi(io.api, board)
    s.note = noteOf(r)
    if (r.isOk) {
      s.picker = null
      s.board = null
      s.fetchedAt = 0
      s.firstCol = 0
    }
    await pull()
  }

  // A role on a ticket being started: finding its repo and starting Claude
  // take a while, and pressing its key again meanwhile must not ask twice.
  const starting = new Set<string>()
  // Starting agents, which closing the popup waits for, so the card shows its
  // link once it's back.
  const work = workSet()

  async function startAgent(ticket: Ticket, role: Role, fix: boolean): Promise<void> {
    const id = `${ticket.key}:${role}`
    s.note = { text: t('tickets.notes.starting', { key: ticket.key, role: t(`tickets.roles.${role}`) }), tone: 'working' }
    io.draw()
    if (starting.has(id)) return
    starting.add(id)
    const once = async () => {
      const r = await startOverApi(io.api, ticket.key, role, fix)
      s.note = noteOf(r)
      s.agents = io.agents() ?? s.agents
      await pull()
    }
    try {
      await work.track(once())
    } finally {
      starting.delete(id)
    }
  }

  function open(url: string, key: string): void {
    const opened = () => {
      s.note = { text: t('tickets.notes.opened', { key }), tone: 'ok' }
    }
    const failed = () => {
      s.note = { text: t('tickets.notes.noOpener'), tone: 'bad' }
      io.draw()
    }
    openLink({ spawn: io.spawn, log, opened, failed }, url, { id: key })
  }

  async function goTo(agent: Agent, key: string): Promise<void> {
    const shown = await io.go(agent, where.layout)
    log.info('agent opened', { id: key, ok: shown.ok })
    if (shown.ok) return io.quit()
    s.note = { text: shown.message || t('tickets.notes.notOpened'), tone: 'bad' }
    io.draw()
  }

  // Settings can't open over this popup (tmux has one popup a client), so it
  // opens once this one has closed.
  function settings(): void {
    const script = bin('ghostty-settings')
    const child = io.spawn('sh', ['-c', 'sleep 0.3; exec "$0" "$1" tickets', script, where.client], { detached: true, stdio: 'ignore' })
    child.on('error', err => log.warn('settings not opened', { err: err.message }))
    child.unref()
    log.info('settings asked', { client: where.client })
    io.quit()
  }

  // .env from its example when there's none yet, kept to you alone; then
  // dominusd checks what it now holds.
  async function editEnv(): Promise<void> {
    const file = io.envFile
    try {
      const example = join(dirname(file), '.env.example')
      if (!existsSync(file) && existsSync(example)) {
        copyFileSync(example, file)
        chmodSync(file, 0o600)
      }
    } catch (err) {
      log.warn('env not copied', { path: file, err: errorMessage(err) })
    }
    const { editor, cmd, args } = editorCommand(file)
    const r = io.outside(cmd, args)
    if (r.error || r.status !== 0) {
      log.warn('editor not run', { cmd: [editor], exit: r.status, err: r.error?.message })
      s.note = { text: t('tickets.notes.noEditor', { editor }), tone: 'bad' }
    }
    await refresh(true)
  }

  return {
    // The board as dominusd last fetched it; resolves once it's shown.
    load: async (): Promise<void> => {
      s.agents = io.agents() ?? []
      s.screen = screenFor(s)
      await pull()
    },
    refresh,
    // The board again, as dominusd has it now, for the popup's timer.
    pull: async (): Promise<void> => void (await pull()),
    busy: work.busy,
    settled: work.settled,
    agents(): void {
      const a = io.agents()
      if (a) s.agents = a
    },
    async run(act: Act | null): Promise<void> {
      if (!act) return
      switch (act.do) {
        case 'open':
          return open(act.url, act.key)
        case 'start':
          return startAgent(act.ticket, act.role, act.fix)
        case 'go':
          return goTo(act.agent, act.key)
        case 'refresh':
          return refresh(act.fresh ?? true)
        case 'settings':
          return settings()
        case 'env':
          return editEnv()
        case 'check':
          return refresh(true)
        case 'search':
          return search(act.query)
        case 'pick':
          return pick(act.board)
        case 'quit':
          return io.quit()
      }
    },
  }
}
