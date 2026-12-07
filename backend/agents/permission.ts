// Answering a permission prompt from outside the session, as Allow and Deny
// in the tray and the desktop app do: 1 (Yes) or Esc (No) is pressed in the
// agent's pane only while Claude says it waits and the dialog on screen is
// the row's own tool call, so a key never lands in the input box or answers
// a dialog the row wasn't about.

import { basename, join } from 'node:path'

import { isRecord, readJson } from '../core/json.ts'
import { type Logger, errorMessage } from '../core/log.ts'
import type { RunResult } from '../core/proc.ts'
import * as text from '../core/text.ts'

// The tool call in an agents.cmd.allow line, without the words round it.
export function permissionTool(cmd: string | null | undefined): string {
  const [before, after = ''] = text.t('agents.cmd.allow').split('{tool}')
  const s = cmd ?? ''
  return s.startsWith(before) && s.endsWith(after) && s.length >= before.length + after.length ? s.slice(before.length, s.length - after.length) : s
}

// A Bash call a card shows only part of: the first line of several, or its
// start, cut to the card. Allowing it from there would allow what was never
// seen: it's allowed in its session. Denying it is harmless.
export function unseenCommand(cmd: string): '' | 'several lines' | 'cut' {
  const tool = permissionTool(cmd)
  if (/^Bash\(.*⏎\+\d+\)$/s.test(tool)) return 'several lines'
  if (/^Bash\(.*…\)$/s.test(tool)) return 'cut'
  return ''
}

// The dialog may print a file relative, whole or by its name alone ("make
// this edit to board.ts?"), so only the name counts.
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'NotebookEdit'])
// Tools whose dialog shows the argument on lines of its own, so it can be
// matched whole. The rest (Skill, WebSearch, Monitor, Agent, Grep...) say it
// inside a sentence (`Use skill "pr-babysit"?`), where only a substring
// match finds it.
const LINE_TOOLS = new Set(['Bash'])
// Enough of the argument to tell one call from another, and short enough
// that it's on screen before the dialog cuts a long command off.
const MARK_CHARS = 24
// How far above its first choice a dialog's tool call can be, in non-blank
// lines, and the rule Claude Code draws across the top of the dialog (or the
// corner of its box), above which is the conversation.
const DIALOG_LINES = 15
// How near the bottom of the screen, in non-blank lines, the dialog's Yes
// must be, so one scrolled up past later output doesn't count.
const YES_LINES = 15
const DIALOG_TOP = /^\s*(─{8,}\s*$|╭─)/
const squash = (s: string): string => s.replace(/\s+/g, '')

// What of the tool call its dialog surely shows, without whitespace, as the
// dialog wraps and indents it. `within` is a name or argument the dialog says
// inside a sentence; `whole` is a command it shows in full, on lines of its
// own, so a longer command that starts the same (`git push origin main
// --force`) isn't taken for it; else `mark` is how a long one starts.
type Mark = { mark: string; within?: true; whole?: true }

function promptMark(cmd: string): Mark {
  const call = permissionTool(cmd)
  const mcp = call.match(/^(.+) \(MCP\)$/)
  if (mcp) return { mark: squash(mcp[1]), within: true }
  const m = call.match(/^([^(]+)\((.+)\)$/s)
  if (!m) return { mark: squash(call), within: true }
  const [, name, arg] = m
  if (FILE_TOOLS.has(name)) return { mark: squash(basename(arg.replace(/…$/, ''))), within: true }
  // describeTool cut a long one short with an ellipsis the dialog doesn't have.
  const cut = arg.endsWith('…')
  const mark = squash(arg.replace(/…$/, ''))
  if (!LINE_TOOLS.has(name)) return { mark: mark.slice(0, MARK_CHARS), within: true }
  return !cut && mark.length <= MARK_CHARS ? { mark, whole: true } : { mark: mark.slice(0, MARK_CHARS) }
}

// Whether some run of the dialog's lines, from the start of one, is the
// command (`whole`) or starts with it.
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

// Only when this dialog is on screen does 1 or Esc answer it: otherwise the
// key lands in Claude's input box, or answers another dialog whose first
// choice is Yes too (a plan, a question, or the next prompt, come since the
// row was read).
export function showsPermission(screen: string, cmd: string): boolean {
  const lines = screen.split('\n').filter(l => l.trim())
  const yes = lines.findLastIndex(l => /❯\s*1\.\s*Yes/.test(l))
  if (yes < 0 || yes < lines.length - YES_LINES) return false
  const top = lines.slice(0, yes).findLastIndex(l => DIALOG_TOP.test(l))
  const dialog = lines.slice(Math.max(top + 1, yes - DIALOG_LINES), yes + 1)
  const mark = promptMark(cmd)
  return mark.within ? squash(dialog.join('')).includes(mark.mark) : linesShow(dialog, mark)
}

// Whether Claude's session file (<claude dir>/sessions/<pid>.json) says it
// waits on you. One it can't read says no.
export function sessionWaiting(claudeDir: string, a: { id: string; pid: number }, log: Pick<Logger, 'warn'>): boolean {
  const path = join(claudeDir, 'sessions', `${a.pid}.json`)
  // Missing is worth a line too: the row says Claude waits, so its session
  // should be there.
  const r = readJson(path)
  if (r.found && isRecord(r.value)) return r.value.status === 'waiting'
  log.warn('session file unreadable', { id: a.id, path, err: r.found ? 'not a session object' : errorMessage(r.err) })
  return false
}

type Tabs = (...args: string[]) => Promise<RunResult>

// The pane's screen, and whether the agent's prompt is on it: why not when
// it isn't.
export async function promptShown(
  tabs: Tabs,
  pane: string,
  cmd: string,
  waiting: boolean,
  allow = true,
): Promise<{ screen: string; why: '' | 'not waiting' | 'no prompt on screen' | 'several lines' | 'cut' }> {
  const unseen = allow ? unseenCommand(cmd) : ''
  if (unseen) return { screen: '', why: unseen }
  const screen = await tabs('capture-pane', '-p', '-t', pane)
  if (!waiting) return { screen: screen.out, why: 'not waiting' }
  return { screen: screen.out, why: showsPermission(screen.out, cmd) ? '' : 'no prompt on screen' }
}

export const answerKey = (allow: boolean): string => (allow ? '1' : 'Escape')
