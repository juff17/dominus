// The hub's moves to an agent somewhere other than the open session beside
// the list: its tab in the workspace, a new tab for a background agent, its
// diagrams window and its folder in the editor. peek.ts owns the session
// pane and hands these what they need of it.

import { join } from 'node:path'

import type { Agent } from '../agents/classify.ts'
import type { Pane } from '../agents/panes.ts'
import { brief } from '../core/plain.ts'
import { shWord } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { P } from '../tui/term.ts'
import type { Peek, PeekDeps } from './peek.ts'

export type NavDeps = Pick<PeekDeps, 'outer' | 'tabs' | 'run' | 'say' | 'agents' | 'focused' | 'win' | 'CONF' | 'claude' | 'log'>
// What navigation reads of the open session.
export type OpenSession = {
  current: () => Peek | null
  paneAlive: (pane: string) => Promise<boolean>
  openSession: (a: Agent | null) => Promise<void>
}

export type Navigation = {
  goToTab(a: Agent | null): Promise<void>
  toWorkspace(a: Agent, pane: Pane): Promise<void>
  showDiagrams(): Promise<void>
  openEditor(): Promise<void>
}

// The tmux session an open session's pane attaches through.
export const peekSession = (pane: string): string => `peek-${pane.slice(1)}`

export function navigationOf({ outer, tabs, run, say, agents, focused, win: WIN, CONF, claude, log }: NavDeps, session: OpenSession): Navigation {
  async function goToTab(a: Agent | null) {
    if (!a) return
    if (!a.pane && a.jobId) return toTab(a, a.jobId)
    if (!a.pane) return say(t('hub.notes.outsideTabs', { title: a.title }), P.sub)
    // A tab opened from the hub isn't in the workspace, so it opens here.
    if (a.pane.hub) return session.openSession(a)
    return toWorkspace(a, a.pane)
  }

  async function toWorkspace(a: Agent, pane: Pane) {
    // By session as well: a bare window id picks whichever session used it last,
    // which can be the hub's own peek session.
    const r = await tabs('select-window', '-t', `${pane.session}:${pane.window}`)
    // The tab closed since the last state: the workspace would show
    // whichever tab is active, so stay here and say why.
    if (!r.ok) {
      log.warn('tab not found', { id: a.id, window: pane.window, win: pane.win, err: r.err })
      return say(t('hub.notes.tabGone', { title: a.title, err: r.err }), P.red)
    }
    log.info('went to tab', { id: a.id, window: pane.window, win: pane.win })
    if (pane.win === WIN || !WIN) await outer('select-window', '-t', `layout-${WIN}:work`)
    else say(t('hub.notes.switchedTab', { title: a.title, win: pane.win }), P.sub)
  }

  // A background agent has no tab; o gives it one: a new tab in this window
  // that attaches to it, typed into the tab's shell so the shell stays after.
  async function toTab(a: Agent, jobId: string) {
    if (!WIN) return say(t('hub.notes.noLayout'), P.red)
    const made = await tabs('new-window', '-t', `ghostty-${WIN}:`, '-c', a.cwd, '-P', '-F', '#{pane_id}')
    log.info('tab opened', { id: a.id, ok: made.ok, ...(made.ok ? { pane: made.out.trim() } : { err: made.err }) })
    if (!made.ok) return say(t('hub.notes.tabFailed', { err: made.err }), P.red)
    const pane = made.out.trim()
    await tabs('send-keys', '-t', pane, '-l', `${shWord(claude)} attach ${shWord(jobId)}`)
    await tabs('send-keys', '-t', pane, 'Enter')
    await outer('select-window', '-t', `layout-${WIN}:work`)
  }

  // With a tab open beside the list, the tab it shows, followed as you switch
  // tabs in it; otherwise the open background agent's, else the selected
  // agent's. The diagram mod keeps diagrams per tmux pane, or per job for a
  // background agent; a tab parked on a job draws them in the job.
  async function showDiagrams() {
    if (!WIN) return say(t('hub.notes.noLayoutDiagrams'), P.red)
    const peek = session.current()
    const alive = peek !== null && (await session.paneAlive(peek.pane))
    let args: string[]
    if (alive && peek?.window) args = [peekSession(peek.pane)]
    else {
      const open = alive && peek?.id ? agents().find(a => a.id === peek.id) : undefined
      const a = open ?? focused()
      if (!a) return say(t('hub.notes.selectForDiagrams'))
      if (a.jobId) args = [`job:${a.jobId}`, a.title]
      else if (a.pane?.pane) args = [a.pane.pane]
      else return say(t('hub.notes.noDiagrams', { title: a.title }), P.peach)
    }
    const from = args[0]
    const cmd = [join(CONF, 'bin', 'ghostty-diagrams'), String(WIN), ...args]
    const shown = await run(cmd)
    log.info('diagrams shown', { from, ok: shown.ok, ...(shown.ok ? {} : { cmd, err: shown.err }) })
    if (!shown.ok) say(t('hub.notes.diagramsFailed', { err: brief(shown.err) }), P.red)
  }

  // The open session's agent, else the selected card's, in its own folder
  // as dominusd has it: a background agent has no tab whose folder tmux could
  // name. ghostty-editor still finds the repo or worktree from there.
  async function openEditor() {
    const peek = session.current()
    const shown = peek?.id ? agents().find(a => a.id === peek.id) : undefined
    const a = shown ?? focused()
    if (!a) return say(t('hub.notes.selectForEditor'))
    if (!a.cwd) return say(t('hub.notes.noFolderForEditor', { title: a.title }), P.peach)
    const cmd = [join(CONF, 'bin', 'ghostty-editor'), '--dir', a.cwd]
    const opened = await run(cmd)
    log.info('editor opened', { id: a.id, dir: a.cwd, ok: opened.ok, ...(opened.ok ? {} : { cmd, err: opened.err }) })
    if (!opened.ok) say(brief(opened.err, 160) || t('hub.notes.editorFailed'), P.red)
  }

  return { goToTab, toWorkspace, showDiagrams, openEditor }
}
