import { errorMessage } from '../../../core/log.ts'
import { type Clock, type Out, CLOCK, DOCKER_RETRY, type Filter, LOG, RECONNECT_FIRST, RECONNECT_MOST, TIMING, parseSince, stamp, stampMs } from './logs-filter.ts'
import { type Run, run, stream } from './logs-stream.ts'
import { cut, show } from '../../../agents/watching/reply.ts'
import { type Sleep, errFields, sleepS } from '../../../agents/watching/shared.ts'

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
const dockerDeps = (): DockerDeps => ({ sleep: sleepS, clock: CLOCK, state: c => dockerState(c), stream })

export async function watchContainer(container: string, start: number, filt: Filter, out: Out, deps: DockerDeps = dockerDeps()): Promise<never> {
  let since = start
  let told: string | null = null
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

export async function watchContainerOrSay(container: string, since: number, filt: Filter, out: Out, deps: DockerDeps = dockerDeps()): Promise<void> {
  try {
    await watchContainer(container, since, filt, out, deps)
  } catch (err) {
    LOG.error('container watch died', { id: container, ...errFields(err) })
    out(`[watch] ${container}: the watch on it stopped (${errorMessage(err)}); re-arm to watch it again`)
  }
}

export async function runDocker(containers: string[], since: string | null, filt: Filter, out: Out, sleep: Sleep): Promise<never> {
  const start = parseSince(since)
  for (const c of containers) void watchContainerOrSay(c, start, filt, out)
  for (;;) {
    await sleep(15)
    filt.flushRepeats()
  }
}
