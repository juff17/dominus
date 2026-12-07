// The Claude Code process this server serves, whose pid dominusd knows as an
// agent's (daemon/caller.ts). Claude Code starts the server itself, through
// bin/dominus-mcp, which execs Node, so it is normally the parent; a wrapper
// between them (a shell, a version manager's shim) is passed over by walking
// up to the first ancestor with a session file in ~/.claude/sessions.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { CLAUDE_DIR } from '../core/paths.ts'
import { parentPid, readStat } from '../core/procfs.ts'

// Claude Code is a few processes up at most.
const MOST_UP = 6

export type Look = { parentOf: (pid: number) => number; hasSession: (pid: number) => boolean }

const real: Look = {
  parentOf: pid => {
    try {
      return parentPid(readStat(pid))
    } catch {
      return 0
    }
  },
  hasSession: pid => existsSync(join(CLAUDE_DIR, 'sessions', `${pid}.json`)),
}

// The parent itself when no ancestor has a session file: dominusd says
// whether it knows that one.
export function callerPid(start = process.ppid, look: Look = real): number {
  let pid = start
  for (let i = 0; i < MOST_UP && pid > 1; i++) {
    if (look.hasSession(pid)) return pid
    pid = look.parentOf(pid)
  }
  return start
}
