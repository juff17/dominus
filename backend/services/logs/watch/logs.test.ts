import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'

import { Usage } from '../../../agents/watching/args.ts'
import { FIXTURES } from '../../monitors/watchers/fixtures/box.ts'
import { type DockerDeps, type DockerState, DockerError, dockerState, watchContainer, watchContainerOrSay } from './logs-docker.ts'
import { FLOOD_WINDOW, Filter, type FilterArgs, type Limits, TIMING, lineOut, parseSince, stamp, stampMs } from './logs-filter.ts'
import { Replays, feedPrefixed, runK8s } from './logs-k8s.ts'
import { type Pod, kubectl, podKey, podStates, renewedContainers, reportPodChanges, resolveSelector } from './logs-pods.ts'
import { run, startStream } from './logs-stream.ts'
import { parseLogs } from './logs.ts'
import { normalize } from '../../../core/logline.ts'
import { ShapeError } from '../../../agents/watching/reply.ts'
import { Exit } from '../../../agents/watching/shared.ts'
import { Lines } from '../../../agents/watching/lines.ts'

process.env.AGENT_HUB_SETTINGS = join(tmpdir(), 'dominus-no-such-dir', 'settings.json')

const LIMITS: Limits = { trace: 15, line: 400, flood: 25 }
const NOW = Date.UTC(2026, 9, 8, 14, 0, 0)

let t = 1000
let lines: string[] = []
const out = (line: string) => void lines.push(line.length > LIMITS.line ? line.slice(0, LIMITS.line) : line)
const args = (o: Partial<FilterArgs> = {}): FilterArgs => ({ match: [], ignore: [], only_match: false, dedup: 120, ...o })
const filter = (o: Partial<FilterArgs> = {}, limits: Limits = LIMITS, maxSeen?: number) => new Filter(args(o), out, limits, () => t, maxSeen)
const feed = (f: Filter, ...texts: string[]) => {
  for (const x of texts) f.feed('api', x)
  return f
}

beforeEach(() => {
  t = 1000
  lines = []
})

describe('which lines are reported', () => {
  const reported = (text: string, o: Partial<FilterArgs> = {}) => filter(o).classify(text)
  test('error words, structured levels and 5xx are errors', () => {
    for (const x of ['ERROR db connection refused', 'Traceback (most recent call last):', 'request timed out after 30s', 'upstream timeout', 'panic: runtime error', 'worker killed by signal 9', 'out of memory: kill process', 'Segmentation fault']) assert.equal(reported(x), 'error', x)
    for (const x of ['{"level": "error", "msg": "charge declined"}', '{"level":"fatal","msg":"bye"}', 'ts=1 level=error msg="charge declined"', 'ts=1 level=crit msg="disk"']) assert.equal(reported(x), 'error', x)
    for (const x of ['10.0.0.1 - - [08/Oct/2026] "GET /pay HTTP/1.1" 502 12', 'handled request status=503 path=/pay', '{"status": 500, "path": "/pay"}']) assert.equal(reported(x), 'error', x)
  })
  test('quiet lines, success lines and partial words are not', () => {
    for (const x of ['{"level":"info","msg":"charge ok"}', 'ts=1 level=info msg=ready', '10.0.0.1 - - [08/Oct/2026] "GET /pay HTTP/1.1" 200 12', 'handled request status=200 in 503ms', 'sync finished with 0 errors', 'batch done, no failures', 'result errors=0', 'call returned error=nil', 'errors: []', 'server listening on :8080', 'GET /health 200', 'terrors of the deep', 'registered ValidationError handler']) assert.equal(reported(x), null, x)
  })
  test('match patterns win, case-insensitively, and only-match drops the rest', () => {
    assert.equal(reported('ERROR order synced to ledger', { match: ['synced to ledger'] }), 'match')
    assert.equal(reported('Order SYNCED to ledger', { match: ['synced to ledger'] }), 'match')
    assert.equal(reported('ERROR db down', { match: ['synced'], only_match: true }), null)
  })
})

describe('feeding lines', () => {
  test('an error with its source, ignore, match, and the line limit', () => {
    feed(filter(), 'starting up', 'ERROR db connection refused  \n', 'ready')
    feed(filter({ ignore: ['healthcheck'] }), 'ERROR healthcheck failed', 'ERROR db down')
    feed(filter({ match: ['synced to ledger'] }), 'order 42 synced to ledger')
    assert.deepEqual(lines, ['[error] api: ERROR db connection refused', '[error] api: ERROR db down', '[match] api: order 42 synced to ledger'])
    lines = []
    const short: Limits = { ...LIMITS, line: 80 }
    const cut: string[] = []
    new Filter(args(), lineOut(l => void cut.push(l), short), short, () => t).feed('api', `ERROR ${'x'.repeat(200)}`)
    assert.deepEqual(cut, [`[error] api: ERROR ${'x'.repeat(61)}`])
  })

  test('repeats that differ only in ids and numbers are reported once, then counted', () => {
    feed(filter(), 'ERROR timeout calling 10.0.0.5 after 3000ms for 3f2a9c1e-1b2c-4d5e-8f90-a1b2c3d4e5f6', 'ERROR timeout calling 10.0.0.7 after 3100ms for 0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0')
    assert.equal(lines.length, 1)
    assert.equal(normalize('job 3f2a9c1e-1b2c-4d5e-8f90-a1b2c3d4e5f6 sha deadbeefcafe01 took 31ms'), 'job <uuid> sha <hex> took <n>ms')
    assert.equal(normalize('deploy abc1234 trace 9f8e7d6c failed'), 'deploy <hex> trace <hex> failed')
    assert.equal(normalize('deadbeef accepted after 1234567ms'), 'deadbeef accepted after <n>ms')
    lines = []
    const f = feed(filter(), 'ERROR timeout after 1ms')
    t += 1
    feed(f, 'ERROR timeout after 2ms', 'ERROR timeout after 3ms')
    t += 120
    feed(f, 'ERROR timeout after 4ms')
    assert.deepEqual(lines, ['[error] api: ERROR timeout after 1ms', '[repeat] x3 in last 120s: ERROR timeout after 4ms'])
  })

  test('flush tells repeats once their window passed and forgets quiet ones; the table is capped oldest first', () => {
    const f = feed(filter(), 'ERROR timeout after 1ms', 'ERROR timeout after 2ms', 'ERROR timeout after 3ms', 'ERROR disk full')
    t += 60
    f.flushRepeats()
    assert.equal(lines.length, 2)
    t += 60
    f.flushRepeats()
    f.flushRepeats()
    assert.deepEqual(lines.slice(2), ['[repeat] x2 in last 120s: ERROR timeout after <n>ms'])
    assert.deepEqual([...f.seen.values()].map(s => s.text), ['ERROR timeout after <n>ms'])
    const capped = feed(filter({}, LIMITS, 3), 'ERROR a', 'ERROR b', 'ERROR c')
    t += 1
    feed(capped, 'ERROR a', 'ERROR d')
    assert.deepEqual([...capped.seen.values()].map(s => s.text), ['ERROR c', 'ERROR a', 'ERROR d'])
  })

  test('stack traces follow their error, are cut at the limit, and a repeat swallows its trace', () => {
    feed(filter(), 'ERROR NullPointerException in OrderService', '\tat com.shop.OrderService.pay(OrderService.java:42)', 'Caused by: java.io.IOException: closed', '\t... 12 more', 'INFO next request')
    assert.deepEqual(lines, ['[error] api: ERROR NullPointerException in OrderService', '    at com.shop.OrderService.pay(OrderService.java:42)', '    Caused by: java.io.IOException: closed', '    ... 12 more'])
    lines = []
    feed(filter(), 'ERROR boom', ...Array.from({ length: 30 }, (_, i) => `    at frame${i}`))
    assert.equal(lines.length, 16)
    lines = []
    const trace = ['ERROR unhandled exception in handler', 'Traceback (most recent call last):', '  File "app.py", line 3, in pay', '    charge(card)']
    feed(filter(), ...trace, ...trace)
    assert.equal(lines.length, trace.length)
    lines = []
    feed(filter(), 'Traceback (most recent call last):', '  File "app.py", line 3, in pay', "    order['id']", "KeyError: 'id'", "KeyError: 'name'")
    assert.deepEqual(lines, ['[error] api: Traceback (most recent call last):', '    File "app.py", line 3, in pay', "    order['id']", "    KeyError: 'id'", "[error] api: KeyError: 'name'"])
  })

  test('more than the flood limit in one window is dropped, then counted', () => {
    const f = filter()
    for (const letter of 'abcdefghijklmnopqrstuvwxyzABCD') f.feed('api', `ERROR in module ${letter.repeat(3)}`)
    assert.equal(lines.length, LIMITS.flood)
    t += FLOOD_WINDOW + 1
    f.feed('api', 'ERROR after the flood')
    assert.deepEqual(lines.slice(-2), [`[watch] flood: dropped 5 lines in ${FLOOD_WINDOW}s`, '[error] api: ERROR after the flood'])
  })

  test('lines end at \\n, \\r\\n or a lone \\r, and bytes that aren’t UTF-8 read as U+FFFD', () => {
    const got: string[] = []
    const l = new Lines(x => void got.push(x))
    l.push(Buffer.from('a\r'))
    l.push(Buffer.concat([Buffer.from('\nb\rc\n'), Buffer.from([0xff, 0x64])]))
    l.end()
    assert.deepEqual(got, ['a', 'b', 'c', '�d'])
  })
})

describe('since', () => {
  test('nothing is now, durations count back, times keep their zone', () => {
    assert.equal(parseSince(null, () => NOW), NOW)
    assert.equal(parseSince('5m', () => NOW), NOW - 300_000)
    assert.equal(parseSince('2h', () => NOW), NOW - 7_200_000)
    assert.equal(stamp(parseSince('2026-10-08T12:30:00Z')), '2026-10-08T12:30:00Z')
    assert.equal(stamp(parseSince('2026-10-08T14:30:00+02:00')), '2026-10-08T12:30:00Z')
    assert.equal(stampMs(NOW - 300_000), '2026-10-08T13:55:00.000Z')
    assert.throws(() => parseSince('yesterday'), /--since takes a duration/)
  })
})

describe('docker', () => {
  test('inspect output becomes a state, and failures are docker errors', async () => {
    const answer = (r: [number, string, string]) => async () => r
    assert.deepEqual(await dockerState('api', answer([0, 'exited|137|3|true', ''])), { status: 'exited', exit: '137', restarts: 3, oom: true })
    assert.equal(await dockerState('api', answer([1, '', 'Error: No such object: api'])), null)
    for (const [r, why] of [
      [[1, '', 'permission denied while trying to connect\nto the Docker daemon socket'], /^to the Docker daemon socket$/],
      [[124, '', 'timed out after 30s'], /timed out after 30s/],
      [[0, 'running|0', ''], /^unexpected docker inspect output: "running\|0"$/],
    ] as [[number, string, string], RegExp][]) {
      await assert.rejects(dockerState('api', answer(r)), (e: unknown) => e instanceof DockerError && why.test(e.message))
    }
  })

  test('a missing program is 127, the shell’s code, with the reason', async () => {
    const [code, o, err] = await run(['/nonexistent/docker', 'inspect'])
    assert.deepEqual([code, o, err], [127, '', '/nonexistent/docker is not installed'])
  })

  class Stop extends Error {}
  async function watchOne(states: (DockerState | null | DockerError)[], sleepsBeforeStop = 2): Promise<string[][]> {
    const calls: string[][] = []
    let sleeps = 0
    const deps: DockerDeps = {
      sleep: async () => {
        if (++sleeps === sleepsBeforeStop) throw new Stop()
      },
      clock: { mono: () => t, now: () => NOW },
      state: async () => {
        const s = states.shift()
        if (s instanceof DockerError) throw s
        return s ?? null
      },
      stream: async cmd => {
        calls.push([...cmd])
        return 0
      },
    }
    await assert.rejects(watchContainer('api', NOW - 300_000, filter(), out, deps), Stop)
    return calls
  }
  const running: DockerState = { status: 'running', exit: '0', restarts: 0, oom: false }

  test('a crash says its exit code and OOM, and it reattaches from when the stream ended', async () => {
    const calls = await watchOne([running, { status: 'exited', exit: '137', restarts: 0, oom: true }, running, { status: 'exited', exit: '137', restarts: 0, oom: true }])
    assert.deepEqual(calls[0], ['docker', 'logs', '-f', '--since', '2026-10-08T13:55:00.000Z', 'api'])
    assert.deepEqual(lines.slice(0, 2), ['[watch] attached to api (since 2026-10-08T13:55:00Z)', '[status] api: exited, exit code 137 (OOM killed)'])
    assert.equal(calls[1][4], '2026-10-08T14:00:00.000Z')
  })

  test('a restart, a missing container, and docker failing are each told once', async () => {
    await watchOne([running, { ...running, restarts: 1 }, { ...running, restarts: 1 }])
    assert.ok(lines.includes('[status] api: restarted (1 total)'))
    lines = []
    await watchOne([null, null, running, null], 3)
    assert.deepEqual(lines, ['[status] api: container not found, waiting for it', '[watch] attached to api (since 2026-10-08T13:55:00Z)', '[status] api: container removed'])
    lines = []
    const down = new DockerError('Cannot connect to the Docker daemon')
    const calls = await watchOne([down, down, new DockerError('timed out after 30s'), running, running], 4)
    assert.deepEqual(lines, ['[watch] api: docker failed, retrying: Cannot connect to the Docker daemon', '[watch] api: docker failed, retrying: timed out after 30s', '[watch] attached to api (since 2026-10-08T13:55:00Z)'])
    assert.equal(calls.length, 1)
  })

  test('a container watch that dies is told', async () => {
    const deps = { sleep: async () => {}, clock: { mono: () => t, now: () => NOW }, state: async () => Promise.reject(new ShapeError('no "State" in the answer')), stream: async () => 0 }
    await watchContainerOrSay('api', NOW, filter(), out, deps)
    assert.deepEqual(lines, ['[watch] api: the watch on it stopped (no "State" in the answer); re-arm to watch it again'])
  })
})

describe('kubernetes', () => {
  const k8s = { context: 'staging', namespace: 'pay', deployment: 'payments-api', selector: null }

  test('kubectl commands carry context and namespace; a deployment becomes its selector', async () => {
    assert.deepEqual(kubectl(k8s, 'get', 'pods'), ['kubectl', '--context', 'staging', '-n', 'pay', 'get', 'pods'])
    assert.equal(await resolveSelector(k8s, out, async () => [0, '{"app":"payments","tier":"api"}', '']), 'app=payments,tier=api')
    assert.equal(await resolveSelector({ ...k8s, selector: 'app=x' }, out), 'app=x')
  })

  test('an unreadable deployment ends with [setup]; an unreachable cluster is told once per reason', async () => {
    await assert.rejects(resolveSelector(k8s, out, async () => [1, '', 'not found']), (e: unknown) => e instanceof Exit && e.code === 1)
    assert.deepEqual(lines, ['[setup] cannot read deployment payments-api: not found'])
    lines = []
    const down: [number, string, string] = [1, '', 'Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout']
    const answers: [number, string, string][] = [down, down, [1, '', 'error: You must be logged in to the server (Unauthorized)'], [0, '{"app":"payments"}', '']]
    const waits: number[] = []
    assert.equal(
      await resolveSelector(
        k8s,
        out,
        async () => answers.shift() ?? [1, '', ''],
        async s => void waits.push(s),
      ),
      'app=payments',
    )
    assert.deepEqual(lines, ['[watch] cannot reach staging: Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout, retrying', '[watch] cannot reach staging: error: You must be logged in to the server (Unauthorized), retrying'])
    assert.deepEqual(waits, [5, 10, 20])
  })

  test('pod states sum restarts, skip Completed, and skip a malformed pod', async () => {
    const pods = {
      items: [
        { metadata: { name: 'api-1' }, status: { phase: 'Running', containerStatuses: [{ name: 'app', restartCount: 2, state: { waiting: { reason: 'CrashLoopBackOff' } } }, { name: 'migrate', restartCount: 1, state: { terminated: { reason: 'Completed' } } }] } },
        { metadata: { name: 'api-2' }, status: { phase: 'Pending' } },
        { status: { phase: 'Running' } },
        'not a pod',
      ],
    }
    const got = await podStates(k8s, 'app=x', async () => [0, JSON.stringify(pods), ''])
    assert.ok(got)
    assert.deepEqual([...got.keys()], ['api-1', 'api-2'])
    assert.equal(got.get('api-1')?.restarts, 3)
    assert.deepEqual([...(got.get('api-1')?.reasons ?? [])], ['CrashLoopBackOff'])
    for (const o of ['<html>proxy error</html>', '[]', '{"kind": "Status"}']) assert.equal(await podStates(k8s, 'app=x', async () => [0, o, '']), null, o)
  })

  test('pod changes report adds, removals, restarts and new reasons', () => {
    const pod = (restarts: number, reasons: string[], phase: string): Pod => ({ restarts, reasons: new Set(reasons), phase })
    reportPodChanges(
      new Map([
        ['api-1', pod(1, ['OOMKilled'], 'Running')],
        ['api-2', pod(0, [], 'Running')],
      ]),
      new Map([
        ['api-1', pod(2, ['OOMKilled', 'CrashLoopBackOff'], 'Running')],
        ['api-3', pod(0, [], 'Pending')],
      ]),
      out,
    )
    assert.deepEqual(lines, ['[status] pod added: api-3 (Pending)', '[status] pod gone: api-2', '[status] api-1: restarted (2 total)', '[status] api-1: CrashLoopBackOff'])
  })

  test('only the container that restarted is renewed, and replays drop what a restart reads back', () => {
    const pod = (uid = 'u1', app: unknown[] = [0, 'c1', '2026-12-05T10:00:00Z']): Pod => ({ restarts: 0, reasons: new Set(), phase: 'Running', uid, instances: new Map<unknown, unknown[]>([['app', app], ['sidecar', [0, 's1', '2026-12-05T10:00:00Z']]]) })
    const old = new Map([['api-1', pod()]])
    assert.deepEqual([...renewedContainers(old, new Map([['api-1', pod('u1', [1, 'c2', '2026-12-05T10:05:00Z'])]]))], [podKey('api-1', 'app')])
    assert.deepEqual([...renewedContainers(old, new Map([['api-1', pod('u2')]]))], [podKey('api-1', null)])
    assert.deepEqual([...renewedContainers(old, new Map([['api-1', pod('u1', [1, 'c2', '2026-12-05T10:05:00Z'])]]), Date.UTC(2026, 11, 5, 10, 6))], [])
    const fed: [string, string][] = []
    const sink = { feed: (s: string, x: string) => void fed.push([s, x]) }
    const replays = new Replays(40, { mono: () => t, now: () => NOW })
    for (const l of ['[pod/api-1/app] ERROR charge failed', '[pod/api-1/app] INFO fine']) feedPrefixed(l, sink, replays)
    replays.restart(0)
    for (const l of ['[pod/api-1/app] ERROR charge failed', '[pod/api-1/app] INFO fine', '[pod/api-2/app] ERROR charge failed', '[pod/api-1/app] ERROR charge failed']) feedPrefixed(l, sink, replays)
    assert.deepEqual(fed, [
      ['api-1', 'ERROR charge failed'],
      ['api-1', 'INFO fine'],
      ['api-2', 'ERROR charge failed'],
      ['api-1', 'ERROR charge failed'],
    ])
    feedPrefixed('error: You must be logged in to the server', sink)
    assert.deepEqual(fed.at(-1), ['kubectl', 'error: You must be logged in to the server'])
  })

  describe('a Kubernetes log stream', () => {
    let dir: string
    let saved: NodeJS.ProcessEnv
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'dominus-kubectl-'))
      mkdirSync(join(dir, 'bin'))
      saved = { ...process.env }
      Object.assign(process.env, { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, FAKE_CALLS: join(dir, 'calls'), FAKE_PODS: join(FIXTURES, 'pods.json') })
    })
    afterEach(() => {
      process.env = saved
      rmSync(dir, { recursive: true, force: true })
    })

    test('that keeps being refused backs off, tells it once, and lists the pods first', async () => {
      copyFileSync(join(FIXTURES, 'kubectl_unauthorized.sh'), join(dir, 'bin', 'kubectl'))
      chmodSync(join(dir, 'bin', 'kubectl'), 0o755)
      const podPoll = TIMING.podPoll
      TIMING.podPoll = 0
      const waits: number[] = []
      class Stop extends Error {}
      const sleep = async (s: number) => {
        await new Promise(setImmediate)
        if (s >= 5) waits.push(s)
        if (waits.length === 7) throw new Stop()
      }
      try {
        await assert.rejects(runK8s({ context: 'staging', namespace: 'pay', selector: 'app=api' }, filter(), out, { sleep, clock: { mono: () => performance.now() / 1000, now: () => NOW }, run, start: startStream }), Stop)
      } finally {
        TIMING.podPoll = podPoll
      }
      assert.deepEqual(waits, [5, 10, 20, 40, 80, 120, 120])
      const attached = '[watch] attached to 1 pod(s) app=api in staging/pay (since 2026-10-08T14:00:00Z)'
      assert.deepEqual(lines.slice(0, 2), ['[status] api-7d9f-x2k4p: CrashLoopBackOff, OOMKilled', attached])
      const counts = new Map<string, number>()
      for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1)
      assert.deepEqual(Object.fromEntries(counts), {
        '[status] api-7d9f-x2k4p: CrashLoopBackOff, OOMKilled': 1,
        [attached]: 1,
        '[watch] log stream ended (exit 1), reconnecting': 1,
        '[error] kubectl: error: You must be logged in to the server (Unauthorized)': 1,
      })
    })

    test('starts again for a new pod with every line since, because kubectl logs -l never picks up new pods and shows only 10 old lines without --tail', async () => {
      copyFileSync(join(FIXTURES, 'kubectl_unauthorized.sh'), join(dir, 'bin', 'kubectl'))
      chmodSync(join(dir, 'bin', 'kubectl'), 0o755)
      const podPoll = TIMING.podPoll
      TIMING.podPoll = 0
      class Stop extends Error {}
      const started: (readonly string[])[] = []
      const listed = (...names: string[]): [number, string, string] => [0, JSON.stringify({ items: names.map(name => ({ metadata: { name }, status: { phase: 'Running' } })) }), '']
      const start = (cmd: readonly string[]) => {
        started.push(cmd)
        if (started.length === 2) throw new Stop()
        let isDone = false
        const { promise: exited, resolve } = Promise.withResolvers<number | null>()
        const kill = () => {
          isDone = true
          resolve(0)
          return true
        }
        return { proc: { kill } as unknown as ChildProcess, exited, ended: exited.then(() => {}), code: () => 0, done: () => isDone }
      }
      let asked = 0
      try {
        await assert.rejects(runK8s({ context: 'staging', namespace: 'pay', selector: 'app=api' }, filter(), out, { sleep: async () => {}, clock: { mono: () => performance.now() / 1000, now: () => NOW }, run: async () => (asked++ ? listed('api-1', 'api-2') : listed('api-1')), start }), Stop)
      } finally {
        TIMING.podPoll = podPoll
      }
      assert.ok(started.every(cmd => cmd.includes('--tail=-1')), 'With a selector kubectl shows only the last 10 lines unless --tail=-1 is given.')
      const from = started[1]?.[started[1].indexOf('--since-time') + 1] ?? ''
      assert.ok(Date.parse(from) <= NOW, `the new stream starts at ${from}, after lines the old one may have missed`)
    })
  })
})

describe('the command line', () => {
  test('bad arguments end with exit 2', () => {
    for (const [argv, why] of [
      [['docker', 'api', '--only-match'], '--only-match needs'],
      [['k8s', '-n', 'pay', '--deployment', 'x'], '--context'],
      [['k8s', '--context', 'c', '-n', 'pay', '--deployment', 'x', '-l', 'app=x'], 'not allowed'],
      [['k8s', '--context', 'c', '-n', 'pay'], 'one of the arguments'],
      [[], 'required'],
    ] as [string[], string][]) {
      assert.throws(
        () => parseLogs(argv),
        (e: unknown) => e instanceof Usage && e.code === 2 && e.text.includes(why),
        argv.join(' '),
      )
    }
    assert.deepEqual(parseLogs(['docker', 'api', '--dedup', '5']).dedup, 5)
  })
})

test('a line limit cuts long lines, and no limit keeps them whole', () => {
  const said: string[] = []
  const long = 'x'.repeat(500)
  lineOut(l => void said.push(l), { line: 100 })(long)
  lineOut(l => void said.push(l), { line: 0 })(long)
  assert.equal(said[0], 'x'.repeat(100), 'cut at the limit')
  assert.equal(said[1], long, 'no limit')
})
