// How each dominus-watch-* command runs: SIGTERM handled first thing, the
// events written straight to stdout, a command-line mistake on stderr with
// exit code 2, and anything unforeseen logged and told on stderr with exit
// code 1, in the form of an uncaught Python exception. stdout stays the
// Monitor's.

import { writeSync } from 'node:fs'

import type { Logger } from '../../core/log.ts'
import { Usage } from './args.ts'
import { errFields, pyMessage, pyName } from './py.ts'
import { Exit, type Write, exitOnSigterm, stdoutWriter } from './shared.ts'

// --session, else the Claude Code session the watcher runs under: a
// proposal made through the MCP names that session, so the two agree.
export const sessionOr = (v: unknown): string | null => (typeof v === 'string' ? v : process.env.CLAUDE_CODE_SESSION_ID || null)

const writeAll = (fd: number, text: string): void => {
  const buf = Buffer.from(text, 'utf8')
  for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off)
}

export async function cli(log: Logger, main: (argv: readonly string[], write: Write) => Promise<number>, argv: readonly string[]): Promise<never> {
  exitOnSigterm(log)
  const write = stdoutWriter(log)
  let code: number
  try {
    code = await main(argv, write)
  } catch (err) {
    if (err instanceof Usage) {
      writeAll(err.stdout ? 1 : 2, err.text)
      code = err.code
    } else if (err instanceof Exit) code = err.code
    else {
      log.error('watcher failed', { ...errFields(err), stack: err instanceof Error ? err.stack : undefined })
      writeAll(2, `Traceback (most recent call last):\n${err instanceof Error ? (err.stack ?? '') : ''}\n${pyName(err)}: ${pyMessage(err)}\n`)
      code = 1
    }
  }
  process.exit(code)
}
