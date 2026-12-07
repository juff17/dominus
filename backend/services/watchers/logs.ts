// dominus-watch-logs: stream a service's logs and print only the lines worth
// acting on, for log-watcher.
//
// Built to run under Claude Code's Monitor tool, where every stdout line
// becomes a notification. So the output is filtered, de-duplicated and rate
// limited, and the watcher reconnects on its own when a container restarts or
// pods roll.
//
//   dominus-watch-logs docker CONTAINER [CONTAINER ...] [options]
//   dominus-watch-logs k8s --context CTX -n NS (--deployment NAME | -l SELECTOR) [options]
//
// Options:
//   --match REGEX     extra pattern to report (repeatable), tagged [match]
//   --only-match      report only --match patterns, not the default error set
//   --ignore REGEX    drop lines matching this (repeatable)
//   --since TIME      start point: RFC3339 timestamp or duration like 5m (default: now)
//   --dedup SECONDS   suppress repeats of the same message for this long (default 120)
//
// Output lines:
//   [watch] ...       attach, detach, reconnect notices
//   [status] ...      container/pod state changes (exit, restart, CrashLoopBackOff)
//   [error] SRC: ...  a default error pattern matched
//   [match] SRC: ...  a --match pattern matched
//   [repeat] ...      a suppressed message, with how often it repeated
//   [unwatched] ...   the user stopped this watch from Monitors. It exits

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { constants } from 'node:os'

import { onPath } from '../../core/forge.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { run as runProgram } from '../../core/proc.ts'
import { type Spec, Usage, fail, parse } from './args.ts'
import { cli } from './cli.ts'
import { ShapeError, cut, filled, isDict, items, length, need, opt, parseJson, show, textIn } from './reply.ts'
import { Exit, type Sleep, type Write, errFields, isShape, onExit, settings, sleepS, stoppedByUser } from './shared.ts'

export const LOG = logger('watch_logs')
export const COMMAND = 'dominus-watch-logs'

// Error words, matched in any case, and exception class names, matched as
// written: one pattern each.
const ERROR_WORDS =
  /\b(error|exception|traceback|fatal|panic|critical|unhandled|uncaught|failed|failure|refused|timed? ?out|deadlock|oom|out of memory|killed|segmentation fault|stack ?trace)\b|"level"\s*:\s*"(error|fatal|critical)"|\blevel=(error|fatal|crit)|\b(status|code)[=:"\s]+5\d\d\b|"\s5\d\d\s/i
const ERROR_CLASS = /\b[A-Z]\w*(?:Error|Exception)(?::|$)/
const isError = (text: string): boolean => ERROR_WORDS.test(text) || ERROR_CLASS.test(text)
// Lines that contain an error word but report success.
const BENIGN = /\b(0|no) (errors?|failures?)\b|\berrors?[=:]\s*(0|nil|none|null|\[\])\b/i
// Stack trace continuation lines, kept with the error that started them.
const CONTINUATION = /^(\s+\S|at |Caused by|File "|\.\.\. \d+ more)/
// The unindented line naming the exception, which ends a Python trace and
// starts a Java one: "KeyError: 'id'", "java.lang.IllegalStateException: closed".
const EXCEPTION_LINE = /^(?:[a-z_]\w*\.)*[A-Z]\w*(?:Error|Exception)(?::|$)/

export const FLOOD_WINDOW = 10
// Messages remembered for de-duplication at most. The longest unseen go first.
export const MAX_SEEN = 5000
export const DOCKER_RETRY = 3
// kubectl logs failing at once is retried with a doubling wait. A stream that
// stayed up STREAM_OK seconds was working.
export const RECONNECT_FIRST = 5
export const RECONNECT_MOST = 120
// The waits tests shorten: between pod checks, how long a stream must last
// to count as working, and how long a docker or kubectl call may hang.
export const TIMING = { podPoll: 20, streamOk: 60, runTimeout: 30 }
// How long a container's lines are kept for a replay: twice the pod check,
// fixed as the watch starts.
export const REPLAY_KEEP = 2 * TIMING.podPoll

// The Settings panel's Log watcher limits, read once as the watch starts.
// Counts of lines and characters: a fraction is rounded down.
export type Limits = { trace: number; line: number; flood: number }
export function readLimits(): Limits {
  const s = settings()
  return { trace: Math.trunc(s['logger.traceLines']), line: Math.trunc(s['logger.lineChars']), flood: s['logger.floodLimit'] }
}

export type Out = (line: string) => void

// One line on stdout, cut to the line limit.
export function lineOut(write: Write, limits: Pick<Limits, 'line'>): Out {
  return line => {
    const shown = length(line) > limits.line ? cut(line, limits.line) : line
    write(shown)
    if (LOG.enabled('debug')) LOG.debug('event', { text: shown })
  }
}

const mono = (): number => performance.now() / 1000

// mono: seconds on the monotonic clock; now: ms since the epoch.
export type Clock = { mono: () => number; now: () => number }
export const CLOCK: Clock = { mono, now: Date.now }

// A --since: nothing for now, 30s / 5m / 2h back from now, or an ISO time
// (one without a zone is local time). In ms since the epoch.
export function parseSince(value: string | null | undefined, now: () => number = Date.now): number {
  if (!value) return now()
  const m = /^(\d+)([smh])$/.exec(value)
  if (m) return now() - Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] as 's' | 'm' | 'h'] * 1000
  const at = Date.parse(value)
  if (Number.isNaN(at)) throw new Error(`--since takes a duration such as 5m or an ISO time, not ${JSON.stringify(value)}`)
  return at
}

// A time as docker's and kubectl's --since and the [watch] lines take it:
// UTC to the second, or with milliseconds.
export const stamp = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
export const stampMs = (ms: number): string => new Date(ms).toISOString()

// Ids, numbers and timestamps collapsed, so repeats of one message match.
export function normalize(text: string): string {
  return text
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '<uuid>')
    .replace(/\b[0-9a-f]{12,}\b/gi, '<hex>')
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,11}\b/gi, '<hex>')
    .replace(/\d+/g, '<n>')
}

// A user's pattern. Python's spellings of named groups and anchors, which
// people often write, read as JS's.
const userPattern = (p: string): RegExp =>
  new RegExp(
    p
      .replace(/\(\?P</g, '(?<')
      .replace(/\(\?P=(\w+)\)/g, '\\k<$1>')
      .replace(/\\A/g, '^')
      .replace(/\\Z/g, '$'),
    'i',
  )

export type FilterArgs = { match: string[]; ignore: string[]; only_match: boolean; dedup: number }
type Seen = { tag: string; text: string; first: number; count: number }

export class Filter {
  readonly match: RegExp[]
  readonly ignore: RegExp[]
  readonly onlyMatch: boolean
  readonly dedup: number
  // tag and normalized message -> when its window began, repeats since.
  readonly seen = new Map<string, Seen>()
  windowStart: number
  windowCount = 0
  floodDropped = 0
  // source -> [continuation lines left, whether to print them]
  readonly continuing = new Map<string, [number, boolean]>()
  readonly out: Out
  readonly limits: Limits
  readonly clock: () => number
  readonly maxSeen: number

  constructor(args: FilterArgs, out: Out, limits: Limits, clock: () => number = mono, maxSeen = MAX_SEEN) {
    this.match = args.match.map(userPattern)
    this.ignore = args.ignore.map(userPattern)
    this.onlyMatch = args.only_match
    this.dedup = args.dedup
    this.out = out
    this.limits = limits
    this.clock = clock
    this.maxSeen = maxSeen
    this.windowStart = clock()
  }

  classify(text: string): 'match' | 'error' | null {
    if (this.match.some(p => p.test(text))) return 'match'
    if (!this.onlyMatch && isError(text) && !BENIGN.test(text)) return 'error'
    return null
  }

  feed(source: string, raw: string): void {
    const text = raw.trimEnd()
    if (!text || this.ignore.some(p => p.test(text))) return
    const tag = this.classify(text)
    // A trace whose error was suppressed as a repeat is swallowed rather than printed.
    const [left, keep] = this.continuing.get(source) ?? [0, false]
    const exceptionLine = EXCEPTION_LINE.test(text)
    if (left && tag !== 'match' && (CONTINUATION.test(text) || exceptionLine)) {
      // Right after the error, the exception line opens a Java trace. After
      // stack lines, it is the last line of a Python one.
      const ends = exceptionLine && left < this.limits.trace
      this.continuing.set(source, ends ? [0, false] : [left - 1, keep])
      if (keep) this.send(`    ${text.trim()}`)
      return
    }
    if (tag === null) {
      this.continuing.set(source, [0, false])
      return
    }
    const norm = normalize(text)
    const key = `${tag}\0${norm}`
    const entry = this.seen.get(key)
    const t = this.clock()
    if (entry && t - entry.first < this.dedup) {
      entry.count++
      // Seen again, so it is the last to be forgotten at maxSeen.
      this.seen.delete(key)
      this.seen.set(key, entry)
      this.continuing.set(source, [this.limits.trace, false])
      return
    }
    if (entry?.count) {
      if (this.send(`[repeat] x${entry.count + 1} in last ${this.dedup}s: ${text}`)) this.remember(key, tag, norm, t)
      this.continuing.set(source, [this.limits.trace, false])
      return
    }
    this.continuing.set(source, tag === 'error' ? [this.limits.trace, true] : [0, false])
    // Only one told counts as seen: one the flood limit dropped is told
    // fresh next time, not as a repeat of what was never seen.
    if (this.send(`[${tag}] ${source}: ${text}`)) this.remember(key, tag, norm, t)
  }

  // Starts key's window at t, newest last, so the oldest go first once there
  // are maxSeen.
  remember(key: string, tag: string, text: string, t: number): void {
    this.seen.delete(key)
    this.seen.set(key, { tag, text, first: t, count: 0 })
    while (this.seen.size > this.maxSeen) {
      const oldest = this.seen.keys().next().value
      if (oldest === undefined) break
      this.seen.delete(oldest)
    }
  }

  // A new flood window once the last is over, telling what it dropped.
  private window(t: number): void {
    if (t - this.windowStart > FLOOD_WINDOW) {
      if (this.floodDropped) this.out(`[watch] flood: dropped ${this.floodDropped} lines in ${FLOOD_WINDOW}s`)
      this.windowStart = t
      this.windowCount = 0
      this.floodDropped = 0
    }
  }

  // Whether the line went out: past the flood limit in a window it's dropped.
  private send(line: string): boolean {
    this.window(this.clock())
    this.windowCount++
    if (this.windowCount > this.limits.flood) {
      this.floodDropped++
      return false
    }
    this.out(line)
    return true
  }

  // A [watch] line, counted against the flood limit like any other.
  notice(line: string): void {
    this.send(line)
  }

  // Tells messages that kept repeating after their first report, and forgets
  // those whose window passed with no repeat.
  flushRepeats(): void {
    const t = this.clock()
    // A burst followed by silence still says what it dropped.
    this.window(t)
    for (const [key, entry] of [...this.seen]) {
      if (t - entry.first < this.dedup) continue
      if (entry.count) {
        this.send(`[repeat] x${entry.count} in last ${this.dedup}s: ${entry.text}`)
        entry.first = t
        entry.count = 0
      } else this.seen.delete(key)
    }
  }
}

// ------------------------------------------------------------ processes

// A stream's lines: \n, \r\n and a lone \r each end one, and bytes that
// aren't UTF-8 read as U+FFFD.
export class Lines {
  private buf = ''
  private readonly decoder = new TextDecoder('utf-8')
  private readonly onLine: (line: string) => void
  constructor(onLine: (line: string) => void) {
    this.onLine = onLine
  }
  push(chunk: Uint8Array): void {
    this.buf += this.decoder.decode(chunk, { stream: true })
    this.drain(false)
  }
  end(): void {
    this.buf += this.decoder.decode()
    this.drain(true)
  }
  private drain(final: boolean): void {
    for (;;) {
      const i = this.buf.search(/[\r\n]/)
      if (i < 0) break
      // A \r last in a chunk may be the first half of a \r\n.
      if (this.buf[i] === '\r' && i === this.buf.length - 1 && !final) break
      const skip = this.buf[i] === '\r' && this.buf[i + 1] === '\n' ? 2 : 1
      const line = this.buf.slice(0, i)
      this.buf = this.buf.slice(i + skip)
      this.onLine(line)
    }
    if (final && this.buf) {
      const line = this.buf
      this.buf = ''
      this.onLine(line)
    }
  }
}

// A program to start that isn't there, as the system says it (ENOENT).
export class NotInstalled extends Error {
  readonly code = 'ENOENT'
  constructor(prog: string) {
    super(`${prog} is not installed`)
    this.name = 'NotInstalled'
  }
}

// The children streaming now, stopped with the watcher.
const children = new Set<ChildProcess>()
let stopsChildren = false

export type Streaming = { proc: ChildProcess; exited: Promise<number | null>; ended: Promise<void>; code: () => number | null; done: () => boolean }

// cmd with stderr on the same pipe as stdout, through sh, so the two keep
// the order they were written in.
export function startStream(cmd: readonly string[], onLine: (line: string) => void): Streaming {
  const prog = cmd[0] ?? ''
  if (prog.includes('/') ? !existsSync(prog) : !onPath(prog)) throw new NotInstalled(prog)
  if (!stopsChildren) {
    stopsChildren = true
    onExit(() => {
      for (const c of children) c.kill('SIGTERM')
    })
  }
  const proc = spawn('sh', ['-c', 'exec "$@" 2>&1', 'sh', ...cmd], { stdio: ['ignore', 'pipe', 'ignore'] })
  children.add(proc)
  const lines = new Lines(onLine)
  let code: number | null = null
  let done = false
  const exited = new Promise<number | null>(resolve => {
    proc.on('exit', (c, signal) => {
      done = true
      // A signal reads as its number made negative.
      code = c ?? (signal ? -(constants.signals[signal] ?? 0) : null)
      children.delete(proc)
      resolve(code)
    })
    proc.on('error', () => {
      done = true
      children.delete(proc)
      resolve(null)
    })
  })
  const ended = new Promise<void>(resolve => {
    proc.stdout?.on('data', (d: Buffer) => lines.push(d))
    proc.stdout?.on('close', () => {
      lines.end()
      resolve()
    })
  })
  return { proc, exited, ended, code: () => code, done: () => done }
}

// Feeds every line of cmd to the filter. Resolves to its exit code once it's
// done and read.
export async function stream(cmd: readonly string[], source: string, filt: Pick<Filter, 'feed'>): Promise<number | null> {
  const s = startStream(cmd, line => filt.feed(source, line))
  const code = await s.exited
  await s.ended
  return code
}

export type RunOut = [number, string, string]

// The last failure logged for each command, so one retried every few seconds
// logs at warn once and at debug after that.
const lastFailure = new Map<string, string>()

// [exit code, stdout, stderr]. A timeout reads as 124 and a missing program
// as 127, the shell's codes, with the reason as stderr; one a signal ended
// as -9.
export async function run(cmd: readonly string[]): Promise<RunOut> {
  const got = await runProgram([...cmd], { timeout: TIMING.runTimeout * 1000, maxBuffer: 64 * 1024 * 1024 })
  const r: RunOut =
    got.code === 'ETIMEDOUT'
      ? [124, '', `timed out after ${TIMING.runTimeout}s`]
      : got.exit === null && /\bENOENT\b/.test(got.err)
        ? [127, '', `${cmd[0]} is not installed`]
        : got.exit === null && /\bEACCES\b/.test(got.err)
          ? [127, '', `${cmd[0]} can't be run (permission denied)`]
          : // With stderr empty, run() gives execFile's "Command failed: ..." instead.
            [got.exit ?? -9, got.out.trim(), got.err.startsWith('Command failed: ') ? '' : got.err.trim()]
  const [code, , err] = r
  if (code) {
    const what = cmd.slice(0, 3).join(' ')
    const level = lastFailure.get(what) === err ? 'debug' : 'warn'
    lastFailure.set(what, err)
    LOG[level]('command failed', { cmd, exit: code, err: err.slice(-4000) })
  }
  return r
}

export type Run = (cmd: readonly string[]) => Promise<RunOut>

// ------------------------------------------------------------ docker

// docker could not say whether the container exists: daemon down, no docker,
// a timeout, or output it did not expect.
export class DockerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DockerError'
  }
}

const NOT_FOUND = /no such (object|container)/i

export type DockerState = { status: string; exit?: string; restarts?: number; oom?: boolean }

export async function dockerState(container: string, runner: Run = run): Promise<DockerState | null> {
  const [code, out, err] = await runner(['docker', 'inspect', '-f', '{{.State.Status}}|{{.State.ExitCode}}|{{.RestartCount}}|{{.State.OOMKilled}}', container])
  if (code) {
    if (NOT_FOUND.test(err)) return null
    throw new DockerError(err ? (err.split(/\r?\n/).at(-1) ?? '') : `docker inspect exit ${code}`)
  }
  const parts = out.split('|')
  const restarts = parts.length === 4 && /^\s*[+-]?\d+(?:_\d+)*\s*$/.test(parts[2]) ? Number(parts[2].trim().replace(/_/g, '')) : null
  if (restarts === null) {
    LOG.warn('inspect unreadable', { id: container, out: cut(out, 200) })
    throw new DockerError(`unexpected docker inspect output: ${JSON.stringify(cut(out, 200))}`)
  }
  return { status: parts[0], exit: parts[1], restarts, oom: parts[3] === 'true' }
}

export type DockerDeps = {
  sleep: Sleep
  clock: Clock
  state: (container: string) => Promise<DockerState | null>
  stream: (cmd: readonly string[], source: string, filt: Filter) => Promise<number | null>
}
export const dockerDeps = (): DockerDeps => ({ sleep: sleepS, clock: CLOCK, state: c => dockerState(c), stream })

export async function watchContainer(container: string, start: number, filt: Filter, out: Out, deps: DockerDeps = dockerDeps()): Promise<never> {
  let since = start
  // Why the container can't be watched, as last told, so a retry loop tells it once.
  let told: string | null = null
  // Streams in a row that failed at once with the container still running
  // (a logging driver docker logs can't read): backed off and told once.
  let quick = 0
  for (;;) {
    let state: DockerState | null
    try {
      state = await deps.state(container)
    } catch (err) {
      if (!(err instanceof DockerError)) throw err
      if (told !== err.message) {
        told = err.message
        out(`[watch] ${container}: docker failed, retrying: ${err.message}`)
      }
      await deps.sleep(DOCKER_RETRY)
      continue
    }
    if (state === null) {
      if (told !== 'missing') {
        told = 'missing'
        out(`[status] ${container}: container not found, waiting for it`)
      }
      await deps.sleep(DOCKER_RETRY)
      continue
    }
    told = null
    if (state.status !== 'running') {
      // Stopped while a failing stream was backed off: said once.
      if (quick) {
        quick = 0
        out(`[status] ${container}: ${state.status}`)
      }
      await deps.sleep(2)
      continue
    }
    if (!quick) out(`[watch] attached to ${container} (since ${stamp(since)})`)
    const started = deps.clock.mono()
    const restarts = state.restarts ?? 0
    const code = await deps.stream(['docker', 'logs', '-f', '--since', stampMs(since), container], container, filt)
    since = deps.clock.now()
    let after: DockerState | null
    try {
      after = await deps.state(container)
    } catch (err) {
      if (!(err instanceof DockerError)) throw err
      // Told by the next pass round the loop.
      after = { status: 'running' }
    }
    if (after === null) out(`[status] ${container}: container removed`)
    else if (after.status === 'running' && (after.restarts ?? restarts) > restarts) out(`[status] ${container}: restarted (${after.restarts} total)`)
    else if (after.status !== 'running') out(`[status] ${container}: ${after.status}, exit code ${show(after.exit)}${after.oom ? ' (OOM killed)' : ''}`)
    else if (code && deps.clock.mono() - started < TIMING.streamOk) {
      quick++
      if (quick === 1) out(`[watch] ${container}: docker logs fails as soon as it starts (exit ${code}) while it runs, retrying`)
      LOG.warn('log stream ended at once', { id: container, tries: quick })
      await deps.sleep(Math.min(RECONNECT_FIRST * 2 ** (quick - 1), RECONNECT_MOST))
      continue
    }
    quick = 0
    await deps.sleep(2)
  }
}

// A container's watch. One that stops on an error is told, so the watch
// doesn't go quiet on that container while the others carry on.
export async function watchContainerOrSay(container: string, since: number, filt: Filter, out: Out, deps: DockerDeps = dockerDeps()): Promise<void> {
  try {
    await watchContainer(container, since, filt, out, deps)
  } catch (err) {
    LOG.error('container watch died', { id: container, ...errFields(err) })
    out(`[watch] ${container}: the watch on it stopped (${errorMessage(err)}); re-arm to watch it again`)
  }
}

async function runDocker(containers: string[], since: string | null, filt: Filter, out: Out, sleep: Sleep): Promise<never> {
  const start = parseSince(since)
  for (const c of containers) void watchContainerOrSay(c, start, filt, out)
  for (;;) {
    await sleep(15)
    filt.flushRepeats()
  }
}

// ------------------------------------------------------------ kubernetes

export type K8sArgs = { context: string; namespace: string; kubeconfig?: string | null; deployment?: string | null; selector?: string | null }

export const kubectl = (args: K8sArgs, ...rest: string[]): string[] => ['kubectl', ...(args.kubeconfig ? ['--kubeconfig', args.kubeconfig] : []), '--context', args.context, '-n', args.namespace, ...rest]

// A deployment or context that doesn't exist won't appear by waiting. Any
// other failure (off the VPN, an expired login, a timeout) may pass.
const GONE = /NotFound|not found|does not exist/i

export async function resolveSelector(args: K8sArgs, out: Out, runner: Run = run, sleep: Sleep = sleepS): Promise<string> {
  if (args.selector) return args.selector
  let told: string | null = null
  let wait = RECONNECT_FIRST
  for (;;) {
    const [code, stdout, err] = await runner(kubectl(args, 'get', 'deploy', args.deployment ?? '', '-o', 'jsonpath={.spec.selector.matchLabels}'))
    if (!code && stdout) {
      const labels = parseJson(stdout)
      if (!isDict(labels)) throw new ShapeError(`expected the deployment's labels as an object, got ${stdout.slice(0, 100)}`)
      return Object.entries(labels)
        .map(([k, v]) => `${k}=${show(v)}`)
        .join(',')
    }
    if (!code || GONE.test(err)) {
      // [setup]: it exits, and the skill doesn't re-arm a watch that can't start.
      out(`[setup] cannot read deployment ${args.deployment}: ${err || 'no selector'}`)
      LOG.error('deployment unreadable', { id: args.deployment, err: err || 'no selector' })
      throw new Exit(1)
    }
    const reason = err ? (err.split(/\r?\n/).at(-1) ?? '') : `exit ${code}`
    if (reason !== told) {
      out(`[watch] cannot reach ${args.context}: ${reason}, retrying`)
      told = reason
    }
    await sleep(wait)
    wait = Math.min(wait * 2, RECONNECT_MOST)
  }
}

export type Pod = { restarts: number; reasons: Set<unknown>; phase: unknown; uid?: unknown; containers?: number; instances?: Map<unknown, readonly unknown[]> }
export type Pods = Map<string, Pod>

// What podStates() has warned about, for the watcher's life.
export const UNREADABLE_PODS = new Set<string>()

// [name, state] for one item of kubectl's pod list. One of an unexpected
// shape is a ShapeError.
export function podState(it: unknown): [string, Pod] {
  const meta = need(it, 'metadata')
  const name = textIn(need(meta, 'name'), 'a pod name')
  const status = opt(it, 'status', {})
  let restarts = 0
  const reasons = new Set<unknown>()
  const instances = new Map<unknown, readonly unknown[]>()
  for (const cs of items(opt(status, 'containerStatuses', []), 'containerStatuses')) {
    const count = opt(cs, 'restartCount', 0)
    if (typeof count !== 'number') throw new ShapeError(`restartCount is ${JSON.stringify(count)}, not a number`)
    restarts += count
    // Which run of the container is up: a restart or a new id is another,
    // and when it started says whether a stream began before it.
    const state = opt(cs, 'state', {})
    const started = opt(opt(state, 'running', {}), 'startedAt')
    instances.set(opt(cs, 'name'), [count, opt(cs, 'containerID'), started])
    for (const key of ['waiting', 'terminated']) {
      const reason = opt(opt(state, key, {}), 'reason')
      if (filled(reason) && reason !== 'Completed') reasons.add(reason)
    }
  }
  const spec = opt(it, 'spec', {})
  const containers = items(opt(spec, 'containers', []), 'containers').length + items(opt(spec, 'initContainers', []), 'initContainers').length
  return [name, { restarts, reasons, phase: opt(status, 'phase'), uid: opt(meta, 'uid'), containers, instances }]
}

export async function podStates(args: K8sArgs, selector: string, runner: Run = run): Promise<Pods | null> {
  const [code, out] = await runner(kubectl(args, 'get', 'pods', '-l', selector, '-o', 'json'))
  if (code) return null
  let list: unknown[]
  try {
    list = items(need(parseJson(out), 'items'), 'the pod list')
  } catch (err) {
    if (!isShape(err)) throw err
    // Read as a failed call: the next poll asks again.
    LOG.warn('pod list unreadable', { ...errFields(err), out: cut(out, 200) })
    return null
  }
  const pods: Pods = new Map()
  for (const it of list) {
    // One pod of an unexpected shape mustn't cost the others their states;
    // it's left out, and said once in the log.
    try {
      const [name, pod] = podState(it)
      pods.set(name, pod)
    } catch (err) {
      if (!isShape(err)) throw err
      const said = errorMessage(err)
      if (!UNREADABLE_PODS.has(said)) {
        UNREADABLE_PODS.add(said)
        LOG.warn('pod unreadable', { err: said, item: cut(JSON.stringify(it) ?? '', 200) })
      }
    }
  }
  return pods
}

// A pod and container, or a pod's every container (null), as one key.
export const podKey = (pod: string, container: unknown): string => JSON.stringify([pod, container ?? null])
const podOf = (key: string): string => (JSON.parse(key) as [string, unknown])[0]

// A Kubernetes time (2026-12-05T10:00:00Z) in ms since the epoch, or null.
function utcOf(text: unknown): number | null {
  const m = typeof text === 'string' ? /^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{1,2}):(\d{1,2})Z$/.exec(text) : null
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m.map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 61) return null
  return Date.UTC(y, mo - 1, d, h, mi, s)
}

const samePair = (a: readonly unknown[] | undefined, b: readonly unknown[]): boolean => a !== undefined && a.length >= 2 && a[0] === b[0] && a[1] === b[1]

// The keys whose run changed between two pod states: restarted, or with a
// new id, and a pod made again (all its containers). kubectl follows one run
// of a container, so these are the ones a stream no longer reads. A run that
// started before the stream (`streamFrom`) is the one it reads, so isn't.
export function renewedContainers(old: Pods, now: Pods, streamFrom?: number | null): Set<string> {
  const out = new Set<string>()
  for (const [n, pod] of now) {
    const was = old.get(n)
    if (!was) continue
    if ((pod.uid ?? null) !== (was.uid ?? null)) {
      out.add(podKey(n, null))
      continue
    }
    const before = was.instances ?? new Map()
    for (const [c, run] of pod.instances ?? new Map()) {
      if (!before.has(c) || samePair(before.get(c), run)) continue
      const at = utcOf(run[2])
      if (streamFrom && at !== null && at < streamFrom) continue
      out.add(podKey(n, c))
    }
  }
  return out
}

export function reportPodChanges(old: Pods, now: Pods, out: Out): void {
  for (const name of [...now.keys()].filter(n => !old.has(n)).sort()) out(`[status] pod added: ${name} (${show(now.get(name)?.phase) || 'unknown'})`)
  for (const name of [...old.keys()].filter(n => !now.has(n)).sort()) out(`[status] pod gone: ${name}`)
  for (const name of [...now.keys()].filter(n => old.has(n)).sort()) {
    const a = old.get(name) as Pod
    const b = now.get(name) as Pod
    if (b.restarts > a.restarts) out(`[status] ${name}: restarted (${b.restarts} total)`)
    for (const reason of [...b.reasons].filter(r => !a.reasons.has(r)).map(show).sort()) out(`[status] ${name}: ${reason}`)
  }
}

// What each pod's container sent lately, so the stretch a restart for a new
// pod set reads back is dropped, rather than told again as repeats of errors
// that happened once. A container's replay comes before anything new from
// it, so the first line it doesn't owe ends its replay.
export class Replays {
  readonly keep: number
  recent = new Map<string, [number, string][]>()
  owed = new Map<string, Map<string, number>>()
  // [when, monotonic] the newest line came.
  last: [number, number] | null = null
  readonly clock: Clock

  constructor(keep = REPLAY_KEEP, clock: Clock = CLOCK) {
    this.keep = keep
    this.clock = clock
  }

  replayed(key: string, line: string): boolean {
    this.last = [this.clock.now(), this.clock.mono()]
    const owed = this.owed.get(key)
    if (owed?.size) {
      const n = owed.get(line) ?? 0
      if (n) {
        owed.set(line, n - 1)
        return true
      }
      this.owed.delete(key)
    }
    const t = this.clock.mono()
    const q = this.recent.get(key) ?? []
    this.recent.set(key, q)
    q.push([t, line])
    while (q.length && t - q[0][0] > this.keep) q.shift()
    return false
  }

  private kept(k: string, pods: ReadonlySet<string>, renewed: ReadonlySet<string>): boolean {
    return pods.has(podOf(k)) && !renewed.has(k) && !renewed.has(podKey(podOf(k), null))
  }

  // What pods gone from the set and `renewed` containers sent goes, and
  // what they owe: the rest still owe what the next stream reads again.
  forget(pods: ReadonlySet<string>, renewed: ReadonlySet<string>): void {
    this.recent = new Map([...this.recent].filter(([k]) => this.kept(k, pods, renewed)))
    this.owed = new Map([...this.owed].filter(([k]) => this.kept(k, pods, renewed)))
  }

  // The stream starts again from `since`, a monotonic time, with `pods`
  // (all, when null): a pod gone from the set is forgotten, and so is what a
  // renewed container sent, since its new run replays none of it.
  restart(since: number, pods: ReadonlySet<string> | null = null, renewed: ReadonlySet<string> = new Set()): void {
    if (pods !== null) this.recent = new Map([...this.recent].filter(([k]) => pods.has(podOf(k))))
    this.recent = new Map([...this.recent].filter(([k]) => !renewed.has(k) && !renewed.has(podKey(podOf(k), null))))
    this.owed = new Map(
      [...this.recent].map(([k, q]) => {
        const counts = new Map<string, number>()
        for (const [t, line] of q) if (t >= since) counts.set(line, (counts.get(line) ?? 0) + 1)
        return [k, counts]
      }),
    )
  }
}

// --prefix lines look like "[pod/NAME/CONTAINER] message".
export function feedPrefixed(line: string, filt: Pick<Filter, 'feed'>, replays?: Replays | null): void {
  const m = /^\[pod\/([^/\]]+)\/([^\]]+)\] ?([^\n]*)/.exec(line)
  if (m) {
    if (replays?.replayed(podKey(m[1], m[2]), m[3])) return
    filt.feed(m[1], m[3])
  } else filt.feed('kubectl', line)
}

export type K8sDeps = { sleep: Sleep; clock: Clock; run: Run; start: (cmd: readonly string[], onLine: (line: string) => void) => Streaming }
export const k8sDeps = (): K8sDeps => ({ sleep: sleepS, clock: CLOCK, run, start: startStream })

const sameKeys = (a: Pods, b: Pods): boolean => a.size === b.size && [...a.keys()].every(k => b.has(k))

export async function runK8s(args: K8sArgs & { since?: string | null }, filt: Filter, out: Out, deps: K8sDeps = k8sDeps()): Promise<never> {
  // Without kubectl, -l would crash on its first stream and --deployment
  // retry "cannot reach" for ever: say it once and end.
  if (!onPath('kubectl')) {
    out('[setup] cannot watch: kubectl is not installed. Install it, then start the watcher again.')
    LOG.error('kubectl missing', { cmd: ['kubectl'] })
    throw new Exit(1)
  }
  const { sleep, clock } = deps
  const selector = await resolveSelector(args, out, deps.run, sleep)
  let since = parseSince(args.since, clock.now)
  let pods = await podStates(args, selector, deps.run)
  let wait = RECONNECT_FIRST
  while (pods === null) {
    if (wait === RECONNECT_FIRST) out(`[watch] cannot reach ${args.context}: its pods can't be listed, retrying`)
    await sleep(wait)
    wait = Math.min(wait * 2, RECONNECT_MOST)
    pods = await podStates(args, selector, deps.run)
  }
  if (!pods.size) out(`[status] no pods match ${selector} in ${args.context}/${args.namespace}`)
  for (const name of [...pods.keys()].sort()) {
    const p = pods.get(name) as Pod
    if (p.reasons.size) out(`[status] ${name}: ${[...p.reasons].map(show).sort().join(', ')}`)
  }

  // kubectl logs -l never picks up pods made after it starts, so the stream
  // starts again whenever the pod set changes.
  let failures = 0
  const replays = new Replays(REPLAY_KEEP, clock)
  for (;;) {
    let restart: [number, Set<string>, Set<string>] | null = null
    let forget: [Set<string>, Set<string>] | null = null
    const where = `${pods.size} pod(s) ${selector} in ${args.context}/${args.namespace}`
    if (!failures) out(`[watch] attached to ${where} (since ${stamp(since)})`)
    // --tail=-1: with -l kubectl shows only each container's last 10 lines
    // unless told, and a reconnect or a new pod's start would lose the rest.
    // One request per container --all-containers streams.
    const streams = Math.max(50, [...pods.values()].reduce((n, p) => n + (p.containers ?? 1), 0) + 5)
    const cmd = kubectl(args, 'logs', '-f', '-l', selector, '--all-containers', '--prefix', '--max-log-requests', String(streams), '--since-time', stamp(since), '--tail=-1')
    const started = clock.mono()
    // Kubernetes' times are whole seconds: a run started in the stream's
    // first second counts as before it.
    const streamFrom = Math.floor(clock.now() / 1000) * 1000 + 1000
    const proc = deps.start(cmd, line => feedPrefixed(line, filt, replays))
    let broke = false
    while (!proc.done()) {
      // After failures, the first look comes once the stream has lasted
      // STREAM_OK, so its coming back is told then.
      const left = TIMING.streamOk - (clock.mono() - started)
      const timeout = failures && left > 0 ? Math.min(TIMING.podPoll, left + 0.05) : TIMING.podPoll
      let timer: NodeJS.Timeout | undefined
      await Promise.race([proc.exited, new Promise<void>(resolve => (timer = setTimeout(resolve, timeout * 1000)))])
      clearTimeout(timer)
      if (proc.done()) continue
      filt.flushRepeats()
      if (failures && clock.mono() - started >= TIMING.streamOk) {
        failures = 0
        filt.notice(`[watch] log stream back for ${where}`)
      }
      const now = await podStates(args, selector, deps.run)
      if (now === null) continue
      reportPodChanges(pods, now, out)
      const renewed = renewedContainers(pods, now, streamFrom)
      if (!sameKeys(now, pods) || renewed.size) {
        pods = now
        since = clock.now() - TIMING.podPoll * 1000
        // --since-time goes in whole seconds, rounded down: what's owed
        // reaches a second further back.
        restart = [clock.mono() - TIMING.podPoll - 1, new Set(pods.keys()), renewed]
        failures = 0
        proc.proc.kill('SIGTERM')
        broke = true
        break
      }
      pods = now
    }
    if (!broke) {
      failures = clock.mono() - started >= TIMING.streamOk ? 0 : failures + 1
      const backoff = Math.min(RECONNECT_FIRST * 2 ** Math.max(failures - 1, 0), RECONNECT_MOST)
      // Told once per run of failures: kubectl's own error comes through the
      // filter, which reports its repeats.
      if (failures <= 1) filt.notice(`[watch] log stream ended (exit ${proc.code() ?? 'unknown'}), reconnecting`)
      LOG[failures <= 1 ? 'warn' : 'debug']('log stream ended', { exit: proc.code(), failures, waitMs: backoff * 1000 })
      // From the newest line read (a second back: --since-time rounds down),
      // so what came between its end and the next stream is read back, and
      // what's read twice dropped. A container that ended the stream by
      // restarting is read again from its new run.
      const now = await podStates(args, selector, deps.run)
      let renewed = new Set<string>()
      if (now !== null) {
        reportPodChanges(pods, now, out)
        renewed = renewedContainers(pods, now)
        pods = now
      }
      const last = replays.last
      if (last && last[1] >= started) {
        since = last[0] - 1000
        restart = [last[1] - 2, new Set(pods.keys()), renewed]
      } else if (renewed.size) forget = [new Set(pods.keys()), renewed]
      await sleep(backoff)
    }
    // Once the old stream's last lines are in, so they count as seen.
    await Promise.race([proc.ended, sleepS(5)])
    if (restart) replays.restart(...restart)
    else if (forget) replays.forget(...forget)
  }
}

// ------------------------------------------------------------ the command

const common = (dedup: number): Spec['options'] => [
  { flags: ['--match'], dest: 'match', kind: 'append', dflt: [] },
  { flags: ['--only-match'], dest: 'only_match', kind: 'flag' },
  { flags: ['--ignore'], dest: 'ignore', kind: 'append', dflt: [] },
  { flags: ['--since'], dest: 'since' },
  { flags: ['--dedup'], dest: 'dedup', int: true, dflt: dedup },
]

const TOP: Spec = { prog: COMMAND, positionals: [{ dest: 'source' }], options: [], description: 'Stream a service\'s logs and print only the lines worth acting on.' }

export type LogsDeps = { write: Write; limits?: Limits; docker?: (args: LogsArgs, filt: Filter, out: Out) => Promise<void>; k8s?: (args: LogsArgs, filt: Filter, out: Out) => Promise<void> }
export type LogsArgs = { source: 'docker' | 'k8s'; containers: string[]; match: string[]; only_match: boolean; ignore: string[]; since: string | null; dedup: number } & K8sArgs

export function parseLogs(argv: readonly string[]): LogsArgs {
  const dedup = settings()['logger.dedup']
  const source = argv[0]
  if (source === undefined) throw fail(TOP, 'the following arguments are required: source')
  if (source === '-h' || source === '--help') throw new Usage(`usage: ${COMMAND} [-h] {docker,k8s} ...\n`, 0, true)
  if (source !== 'docker' && source !== 'k8s') throw fail(TOP, `argument source: invalid choice: ${JSON.stringify(source)} (choose from docker, k8s)`)
  const sub: Spec =
    source === 'docker'
      ? { prog: `${COMMAND} docker`, positionals: [{ dest: 'containers', many: true }], options: common(dedup) }
      : {
          prog: `${COMMAND} k8s`,
          positionals: [],
          options: [
            ...common(dedup),
            { flags: ['--context'], dest: 'context', required: true },
            { flags: ['-n', '--namespace'], dest: 'namespace', required: true },
            { flags: ['--kubeconfig'], dest: 'kubeconfig', help: 'the kubeconfig file kubectl reads (Settings › Monitors › Logs)' },
            { flags: ['--deployment'], dest: 'deployment' },
            { flags: ['-l', '--selector'], dest: 'selector' },
          ],
          exclusive: [{ dests: ['deployment', 'selector'], required: true }],
        }
  const p = parse(sub, argv.slice(1))
  const args = { ...p, source, containers: (p.containers as string[] | null) ?? [] } as unknown as LogsArgs
  if (args.only_match && !args.match.length) throw fail(TOP, '--only-match needs at least one --match')
  return args
}

export async function main(argv: readonly string[], deps: LogsDeps): Promise<number> {
  const args = parseLogs(argv)
  const limits = deps.limits ?? readLimits()
  const out = lineOut(deps.write, limits)
  // A re-arm gives --since the time it expired, as live-tail.md says.
  if (stoppedByUser([COMMAND, ...argv], LOG, undefined, ['--since'])) {
    out('[unwatched] stopped by the user from Monitors; do not re-arm')
    return 0
  }
  const filt = new Filter(args, out, limits)
  const target = args.source === 'docker' ? args.containers : (args.deployment ?? args.selector)
  LOG.info('watch started', { source: args.source, target, dedup: args.dedup })
  try {
    if (args.source === 'docker') await (deps.docker ?? ((a: LogsArgs, f: Filter, o: Out) => runDocker(a.containers, a.since, f, o, sleepS)))(args, filt, out)
    else await (deps.k8s ?? ((a: LogsArgs, f: Filter, o: Out) => runK8s(a, f, o)))(args, filt, out)
  } catch (err) {
    if (err instanceof Exit) return err.code
    throw err
  }
  return 0
}

if (import.meta.main) {
  process.on('SIGINT', () => {
    LOG.info('watch ended', { reason: 'interrupted' })
    process.exit(0)
  })
  await cli(LOG, (argv, write) => main(argv, { write }), process.argv.slice(2))
}
