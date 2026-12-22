import { basename, join } from 'node:path'

import { isRecord, readJson } from '../core/json.ts'
import { SESSIONS } from '../core/paths.ts'
import { showsAntigravityPermission } from './coders/antigravity.ts'
import { type Logger, errorMessage } from '../core/log.ts'
import type { RunResult } from '../core/proc.ts'
import * as text from '../core/text.ts'

export function permissionTool(cmd: string | null | undefined): string {
  const [before, after = ''] = text.t('agents.cmd.allow').split('{tool}')
  const s = cmd ?? ''
  return s.startsWith(before) && s.endsWith(after) && s.length >= before.length + after.length ? s.slice(before.length, s.length - after.length) : s
}

const Unseen = { None: '', SeveralLines: 'several lines', Cut: 'cut' } as const
type Unseen = (typeof Unseen)[keyof typeof Unseen]
export function unseenCommand(cmd: string): Unseen {
  const tool = permissionTool(cmd)
  if (/^Bash\(.*⏎\+\d+\)$/s.test(tool)) return Unseen.SeveralLines
  if (/^Bash\(.*…\)$/s.test(tool)) return Unseen.Cut
  return Unseen.None
}

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'NotebookEdit'])
const LINE_TOOLS = new Set(['Bash'])
const MARK_CHARS = 24
const DIALOG_LINES = 15
const YES_LINES = 15
const DIALOG_TOP = /^\s*(─{8,}\s*$|╭─)/
const squash = (s: string): string => s.replace(/\s+/g, '')

type Mark = { mark: string; within?: true; whole?: true }

function promptMark(cmd: string): Mark {
  const call = permissionTool(cmd)
  const mcp = call.match(/^(.+) \(MCP\)$/)
  if (mcp) return { mark: squash(mcp[1]), within: true }
  const m = call.match(/^([^(]+)\((.+)\)$/s)
  if (!m) return { mark: squash(call), within: true }
  const [, name, arg] = m
  if (FILE_TOOLS.has(name)) return { mark: squash(basename(arg.replace(/…$/, ''))), within: true }
  const cut = arg.endsWith('…')
  const mark = squash(arg.replace(/…$/, ''))
  if (!LINE_TOOLS.has(name)) return { mark: mark.slice(0, MARK_CHARS), within: true }
  return !cut && mark.length <= MARK_CHARS ? { mark, whole: true } : { mark: mark.slice(0, MARK_CHARS) }
}

function linesShow(lines: readonly string[], { mark, whole }: Mark): boolean {
  const squashed = lines.map(squash)
  for (let i = 0; i < squashed.length; i++) {
    let run = ''
    for (let j = i; j < squashed.length && mark.startsWith(run); j++) {
      run += squashed[j]
      if (whole ? run === mark : run.startsWith(mark)) return true
    }
  }
  return false
}

export function showsPermission(screen: string, cmd: string): boolean {
  const lines = screen.split('\n').filter(l => l.trim())
  const yes = lines.findLastIndex(l => /❯\s*1\.\s*Yes/.test(l))
  if (yes < 0 || yes < lines.length - YES_LINES) return false
  const top = lines.slice(0, yes).findLastIndex(l => DIALOG_TOP.test(l))
  const dialog = lines.slice(Math.max(top + 1, yes - DIALOG_LINES), yes + 1)
  const mark = promptMark(cmd)
  return mark.within ? squash(dialog.join('')).includes(mark.mark) : linesShow(dialog, mark)
}

export function sessionWaiting(claudeDir: string, a: { id: string; pid: number; coder?: string }, log: Pick<Logger, 'warn'>, hookedDir = SESSIONS): boolean {
  const path = a.coder ? join(hookedDir, `${a.pid}.json`) : join(claudeDir, 'sessions', `${a.pid}.json`)
  const r = readJson(path)
  if (r.found && isRecord(r.value)) return r.value.status === 'waiting'
  log.warn('session file unreadable', { id: a.id, path, err: r.found ? 'not a session object' : errorMessage(r.err) })
  return false
}

type Tabs = (...args: string[]) => Promise<RunResult>

export const NotShown = { None: '', NotWaiting: 'not waiting', NoPromptOnScreen: 'no prompt on screen', SeveralLines: 'several lines', Cut: 'cut' } as const
export type NotShown = (typeof NotShown)[keyof typeof NotShown]
export async function promptShown(
  tabs: Tabs,
  pane: string,
  cmd: string,
  waiting: boolean,
  allow = true,
  coder?: string,
): Promise<{ screen: string; why: NotShown }> {
  const unseen = allow ? unseenCommand(cmd) : ''
  if (unseen) return { screen: '', why: unseen }
  const screen = await tabs('capture-pane', '-p', '-t', pane)
  if (!waiting) return { screen: screen.out, why: NotShown.NotWaiting }
  const shown = coder === 'antigravity' ? showsAntigravityPermission(screen.out) : showsPermission(screen.out, cmd)
  return { screen: screen.out, why: shown ? NotShown.None : NotShown.NoPromptOnScreen }
}

export const answerKey = (allow: boolean): string => (allow ? '1' : 'Escape')
