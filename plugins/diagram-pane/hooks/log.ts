import type { EngineInterface } from 'claude-code'

// The hub's log line (dominus's docs/logging.md), appended to diagram-pane.log
// in the folder every part of the hub logs to:
//   <UTC time> <LEVEL> diagram-pane: <fixed message> <json fields>
// The last lines are kept in memory too, for the pane's log view, debug ones
// included; the file takes debug lines only when AGENT_HUB_DEBUG=1 or
// AGENT_HUB_LOG_LEVEL says so.

export type Level = 'debug' | 'info' | 'warn' | 'error'
export type Fields = Record<string, unknown>

const COMPONENT = 'diagram-pane'
const MAX_LINES = 300
// Past this the file is renamed to .log.1, as the other loggers do.
const MAX_BYTES = 1024 * 1024
const RANK: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 }

// Module memory, so a reload starts it over.
const lines: string[] = []

export const logLines = (): readonly string[] => lines

export const logLine = (level: Level, message: string, fields: Fields, at = new Date()): string =>
  `${at.toISOString()} ${level.toUpperCase()} ${COMPONENT}: ${message} ${JSON.stringify(fields)}`

type Target = { dir: string; bar: number }
// Read once a load: where the file is and the level bar.
let target: Promise<Target> | undefined
async function findTarget($: EngineInterface): Promise<Target> {
  const state = (await $.env.get('XDG_STATE_HOME')) || `${await $.env.get('HOME')}/.local/state`
  const dir = (await $.env.get('AGENT_HUB_LOG_DIR')) || `${state}/agent-hub/logs`
  const named = RANK[(await $.env.get('AGENT_HUB_LOG_LEVEL')) ?? '']
  const bar = named ?? ((await $.env.get('AGENT_HUB_DEBUG')) === '1' ? RANK.debug! : RANK.info!)
  return { dir, bar }
}

// Lines waiting to be appended. Each write chains one flush, which appends
// whatever is waiting by then, so a burst costs one process and no line is
// left behind by a flush that had just finished.
let queue: string[] = []
let flushed: Promise<void> = Promise.resolve()

// Only a plain file or none, as the hub's loggers write: never through a
// link nor into a FIFO. The hub's logs folder is one no sandboxed agent may
// write; this mod never takes the sandbox's own folder (it isn't sandboxed).
const APPEND =
  'mkdir -p "$1" && f="$1/$2" && if [ "$(stat -c %s "$f" 2>/dev/null || echo 0)" -gt "$3" ]; then mv -f "$f" "$f.1"; fi; ' +
  'if [ -L "$f" ] || { [ -e "$f" ] && [ ! -f "$f" ]; }; then echo "not a plain file" >&2; exit 3; fi; ' +
  'shift 3; printf "%s\\n" "$@" >>"$f"'

async function flush($: EngineInterface, dir: string) {
  if (!queue.length) return
  const batch = queue
  queue = []
  const ran = await $.process.run(['sh', '-c', APPEND, 'sh', dir, `${COMPONENT}.log`, String(MAX_BYTES), ...batch])
  // The file can't take its own failure, so it goes to `claude --debug`'s log.
  if (ran.exitCode !== 0) void $.ui.log(`${COMPONENT}: log append failed ${JSON.stringify({ exit: ran.exitCode, err: ran.stderr.trim(), path: dir })}`, { to: 'debug' })
}

async function write($: EngineInterface, level: Level, message: string, fields: Fields) {
  target ??= findTarget($)
  const { dir, bar } = await target
  if ((RANK[level] ?? 0) < bar) return
  // A /clear goes on under a new session id, so it's read each time.
  const session = await $.session.id()
  queue.push(logLine(level, message, session ? { ...fields, claude_session: session } : fields))
  // A flush that failed was already said by the write that awaited it.
  flushed = flushed.catch(() => undefined).then(() => flush($, dir))
  await flushed
}

// Never throws and never waits: a failure to log goes to `claude --debug`'s log.
export function log($: EngineInterface, level: Level, message: string, fields: Fields = {}) {
  const line = logLine(level, message, fields)
  lines.push(line.slice(11, 23) + line.slice(24))
  if (lines.length > MAX_LINES) lines.shift()
  void write($, level, message, fields).catch(error => {
    target = undefined
    void $.ui.log(`${COMPONENT}: log write failed ${JSON.stringify({ err: describe(error) })}`, { to: 'debug' })
  })
}

export const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))
