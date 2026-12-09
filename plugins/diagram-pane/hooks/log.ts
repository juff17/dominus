import type { EngineInterface } from 'claude-code'

export type Level = 'debug' | 'info' | 'warn' | 'error'
export type Fields = Record<string, unknown>

const COMPONENT = 'diagram-pane'
const MAX_LINES = 300
const MAX_BYTES = 1024 * 1024
const RANK: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 }

const lines: string[] = []

export const logLines = (): readonly string[] => lines

export const logLine = (level: Level, message: string, fields: Fields, at = new Date()): string =>
  `${at.toISOString()} ${level.toUpperCase()} ${COMPONENT}: ${message} ${JSON.stringify(fields)}`

type Target = { dir: string; bar: number }
let target: Promise<Target> | undefined
async function findTarget($: EngineInterface): Promise<Target> {
  const state = (await $.env.get('XDG_STATE_HOME')) || `${await $.env.get('HOME')}/.local/state`
  const dir = (await $.env.get('AGENT_HUB_LOG_DIR')) || `${state}/agent-hub/logs`
  const named = RANK[(await $.env.get('AGENT_HUB_LOG_LEVEL')) ?? '']
  const bar = named ?? ((await $.env.get('AGENT_HUB_DEBUG')) === '1' ? RANK.debug! : RANK.info!)
  return { dir, bar }
}

let queue: string[] = []
let flushed: Promise<void> = Promise.resolve()

const APPEND =
  'mkdir -p "$1" && f="$1/$2" && if [ "$(stat -c %s "$f" 2>/dev/null || echo 0)" -gt "$3" ]; then mv -f "$f" "$f.1"; fi; ' +
  'if [ -L "$f" ] || { [ -e "$f" ] && [ ! -f "$f" ]; }; then echo "not a plain file" >&2; exit 3; fi; ' +
  'shift 3; printf "%s\\n" "$@" >>"$f"'

async function flush($: EngineInterface, dir: string) {
  if (!queue.length) return
  const batch = queue
  queue = []
  const ran = await $.process.run(['sh', '-c', APPEND, 'sh', dir, `${COMPONENT}.log`, String(MAX_BYTES), ...batch])
  if (ran.exitCode !== 0) void $.ui.log(`${COMPONENT}: log append failed ${JSON.stringify({ exit: ran.exitCode, err: ran.stderr.trim(), path: dir })}`, { to: 'debug' })
}

async function write($: EngineInterface, level: Level, message: string, fields: Fields) {
  target ??= findTarget($)
  const { dir, bar } = await target
  if ((RANK[level] ?? 0) < bar) return
  const session = await $.session.id()
  queue.push(logLine(level, message, session ? { ...fields, claude_session: session } : fields))
  flushed = flushed.catch(() => undefined).then(() => flush($, dir))
  await flushed
}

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
