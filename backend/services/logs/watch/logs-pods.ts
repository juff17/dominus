import { errorMessage } from '../../../core/log.ts'
import { type Out, LOG, RECONNECT_FIRST, RECONNECT_MOST } from './logs-filter.ts'
import { type Run, run } from './logs-stream.ts'
import { ShapeError, cut, filled, isDict, items, need, opt, parseJson, show, textIn } from '../../../agents/watching/reply.ts'
import { type Sleep, Exit, errFields, isShape, sleepS } from '../../../agents/watching/shared.ts'

export type K8sArgs = { context: string; namespace: string; kubeconfig?: string | null; deployment?: string | null; selector?: string | null }

export const kubectl = (args: K8sArgs, ...rest: string[]): string[] => ['kubectl', ...(args.kubeconfig ? ['--kubeconfig', args.kubeconfig] : []), '--context', args.context, '-n', args.namespace, ...rest]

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

const UNREADABLE_PODS = new Set<string>()

function podState(it: unknown): [string, Pod] {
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
    LOG.warn('pod list unreadable', { ...errFields(err), out: cut(out, 200) })
    return null
  }
  const pods: Pods = new Map()
  for (const it of list) {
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

export const podKey = (pod: string, container: unknown): string => JSON.stringify([pod, container ?? null])
export const podOf = (key: string): string => (JSON.parse(key) as [string, unknown])[0]

function utcOf(text: unknown): number | null {
  const m = typeof text === 'string' ? /^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{1,2}):(\d{1,2})Z$/.exec(text) : null
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m.map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 61) return null
  return Date.UTC(y, mo - 1, d, h, mi, s)
}

const samePair = (a: readonly unknown[] | undefined, b: readonly unknown[]): boolean => a !== undefined && a.length >= 2 && a[0] === b[0] && a[1] === b[1]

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
