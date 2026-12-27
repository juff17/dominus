import { notOneOf, quietLog, unclean } from '../clean.mjs'
import { bent, brokenJson, mutated, text } from '../junk.mjs'

const LEVELS = ['error', 'warn', 'info', 'debug']
const TONES = ['ok', 'warn', 'bad', 'off']
const STAMP = '2026-12-26T10:00:00.123456789Z'
const LINES = ['ERROR payment failed status=500 tenant=4410', '{"level":"error","msg":"boom","ms":12,"a":{"b":[1]}}', 'Traceback (most recent call last):', '  File "a.py", line 3', 'ValueError: no', 'E1226 10:00:00.1 1 a.go:1] x', 'at Object.run (a.js:1:1)', '0 errors', 'level=warn msg="slow query" ms=900', '\x1b[31mERR\x1b[0m x', 'INFO  ok']
const WORDS = ['ERROR', 'error', 'failed', 'status=500', 'level=', '"', '=', '{"level":', '}', 'a=1', '0123456789abcdef', '\x1b[', '\x1b]0;', 'dominus-logs', '</dominus-logs', ':', 'Error:', '\t', '  ', 'x.y.Z', '|']
const QUERIES = ['status>=500', '"a phrase"', '/^time ?out/i', '-word', 'job.scale:4', 'level=error', '/(a+)+$/', '/[/', 'a:>=x']
const PODS = 'NAME          READY   STATUS             RESTARTS      AGE    POD-TEMPLATE-HASH   CONTROLLER-REVISION-HASH\nweb-5f-abcde   1/1     Running            0             5d3h   5f                  \nweb-5f-fghij   0/1     CrashLoopBackOff   12 (3m ago)   2m10s  5f                  \n'
const WORKLOADS = 'Deployment   web   3   2   <none>   <none>   <none>   <none>\nCronJob   nightly   <none>   <none>   <none>   <none>   2026-12-26T10:00:00Z   <none>\nJob  one  <none> <none> <none> <none> <none> <none> 1 <none> <none>\n'
const WORKLOAD = { kind: 'Deployment', metadata: { name: 'web', generation: 4 }, spec: { replicas: 3, selector: { matchLabels: { app: 'web' }, matchExpressions: [{ key: 'tier', operator: 'In', values: ['a', 'b'] }] }, template: { spec: { containers: [{ image: 'r.io/web:v1.2@sha256:ab' }] } } }, status: { observedGeneration: 4, replicas: 3, updatedReplicas: 2, readyReplicas: 2, availableReplicas: 2, conditions: [{ type: 'Progressing', reason: 'ReplicaSetUpdated', lastUpdateTime: '2026-12-26T10:00:00Z' }] } }
const DOCKER = 'abc\tshop-web-1\trunning\tUp 2 hours (healthy)\tweb:1\tshop\tweb\t/home/a/shop\t1\ndef\tlone\texited\tExited (1) 3 days ago\tx\t\t\t\t\n'
const EVENTS = { items: [{ reason: 'BackOff', message: 'Back-off\nrestarting', type: 'Warning', count: 4, lastTimestamp: '2026-12-26T10:00:00Z' }] }
const PLACES = ['local/shop/web', 'prod/payments/web', 'prod/payments/statefulset:db/db-0/main', 'local', 'arn:aws:eks:eu:1:cluster%2Fprod/ns/web']
const MOST_TABLE = 4000
const NOW = 1_800_000_000_000

export async function open() {
  const { isSlowRegex, matches, parseFields, levelOf, normalize, parseQuery, QueryError } = await import('../../../backend/core/logline.ts')
  const { Lines } = await import('../../../backend/services/logs/stream.ts')
  const { fenced, lineText, pickedLabel, readWhen, unfenced } = await import('../../../backend/services/logs/say.ts')
  const { filterLines, groupLines, SlowRegex } = await import('../../../backend/services/logs/search.ts')
  const { parsePlace, PlaceError, textOf } = await import('../../../backend/services/logs/place.ts')
  const { QUERY_MOST } = await import('../../../backend/daemon/logs-ask.ts')
  const kube = await import('../../../backend/services/logs/kube.ts')
  const docker = await import('../../../backend/services/logs/docker.ts')
  const { LogProblem } = await import('../../../backend/services/logs/world.ts')
  const { Lines: Raw } = await import('../../../backend/services/watchers/lines.ts')
  const { Filter } = await import('../../../backend/services/watchers/logs-filter.ts')
  const { redactor } = await import('../../../backend/core/redact.ts')
  const { wakeText } = await import('../../../backend/bin/lib/logs-wait.ts')
  const notes = { lines: 0, queries: 0, places: 0, kubernetes: 0, docker: 0, watch: 0, secrets: 0 }
  let shown = ''

  const lineOf = r => (r.chance(0.4) ? bent(r, r.pick(LINES), WORDS) : text(r, [...LINES, ...WORDS]))
  function read(r) {
    const reader = new Lines()
    const from = { key: 'k', place: 'local/shop/web', pod: 'web-1', short: 'web', container: 'web' }
    const raw = Array.from({ length: 1 + r.int(6) }, () => lineOf(r))
    shown = JSON.stringify(raw)
    return raw.flatMap(l => reader.read(from, r.chance(0.9) ? STAMP : bent(r, STAMP), l) ?? []).map(x => x.line)
  }

  function lines(r) {
    notes.lines++
    const got = read(r)
    for (const l of got) {
      const bad = notOneOf(l.level, LEVELS, 'a line’s level') || unclean({ ...parseFields(l.text) }) || (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(l.text) ? 'a control character reached a shown line' : '')
      if (bad) return bad
      const level = notOneOf(levelOf(l.text, parseFields(l.text)), LEVELS, 'a level')
      if (level) return level
      normalize(l.text)
      const said = lineText(l, 400, NOW)
      if (/dominus-logs/i.test(said) || said.includes('\n')) return 'a log line that can close its own fence'
    }
    groupLines(got)
    if (got.length) pickedLabel(got, 'k1')
    const wake = wakeText([/** @type {any} */ ({ kind: r.pick(['pods', 'digest', 'repeat', 'x']), at: NOW, place: 'local/shop', text: lineOf(r), count: 2 })], [{ id: 'r1', at: NOW, kind: 'needs_you', title: lineOf(r) }], NOW)
    if ((wake.match(/dominus-logs/gi) ?? []).length !== 2) return 'a log line that can close the fence of a wake message'
    return /<\/dominus-logs id="x">[\s\S]/.test(fenced(unfenced(lineOf(r)), 'x')) ? 'a fence that ends early' : ''
  }

  function queries(r) {
    notes.queries++
    const q = (r.chance(0.5) ? bent(r, r.pick(QUERIES), ['/', '"', '>=', ':', '-', '(', '+', '\\', 'i']) : text(r, QUERIES)).slice(0, QUERY_MOST)
    const got = read(r)
    shown = `${JSON.stringify(q)} on ${shown}`
    readWhen(q, NOW)
    try {
      const parsed = parseQuery(q)
      if (isSlowRegex(parsed)) return ''
      filterLines(got, parsed, r.chance(0.5) ? ['error'] : null)
      if (!parsed.terms.some(t => t.kind === 'regex')) for (const l of got) matches(l, parsed)
    } catch (err) {
      if (!(err instanceof QueryError) && !(err instanceof SlowRegex)) throw err
    }
    return ''
  }

  function places(r) {
    notes.places++
    const said = r.chance(0.8) ? bent(r, r.pick(PLACES), ['/', '%2F', '-', '--', ':', ' ', '..', '%', '_other']) : text(r)
    shown = said
    try {
      const place = parsePlace(said)
      if (place.path.some(seg => seg.startsWith('-') || /[\n\0]/.test(seg))) return `took a place kubectl or docker could read as a flag: ${JSON.stringify(place.path)}`
      const again = parsePlace(textOf(place))
      return JSON.stringify(again) === JSON.stringify(place) ? '' : `${JSON.stringify(place.path)} reads back as ${JSON.stringify(again.path)}`
    } catch (err) {
      if (!(err instanceof PlaceError)) throw err
      return ''
    }
  }

  const world = (r, outs) => ({
    run: async args => {
      const had = outs.find(([word]) => args.some(a => a.includes(word)))?.[1] ?? ''
      const out = typeof had === 'string' ? (r.chance(0.6) ? bent(r, had, ['  ', '\n', '\t', '<none>', '/', '-', '|']).slice(0, MOST_TABLE) : had) : brokenJson(r, JSON.stringify(mutated(r, had, 0.03)))
      shown += `\n  ${args.slice(-4).join(' ').slice(0, 100)}\n    ${out}`
      return r.chance(0.95) ? { ok: true, out, err: '', exit: 0 } : { ok: false, out: '', err: text(r), exit: 1 }
    },
    kubeconfig: () => '',
    contexts: () => [],
    now: () => NOW,
    log: quietLog,
  })

  async function guarded(fn) {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof LogProblem || err instanceof SyntaxError) return ''
      throw err
    }
  }

  async function kubernetes(r) {
    notes.kubernetes++
    shown = ''
    const w = /** @type {any} */ (world(r, [['events', EVENTS], ['custom-columns=KIND', WORKLOADS], ['jobs', 'nightly-1  nightly\n'], ['pods', PODS], ['deployment', WORKLOAD], ['pod', 'web|3|Error|1|2026-12-26T10:00:00Z\n']]))
    return guarded(async () => {
      const f = await kube.workload(w, 'prod', 'payments', 'web')
      const units = await kube.pods(w, 'prod', 'payments', f)
      const all = [await kube.workloads(w, 'prod', 'payments'), units, await kube.lastEnd(w, 'prod', 'payments', 'web-1'), await kube.clusterEvents(w, 'prod', 'payments', ['web']), kube.chooseFollowed(units), kube.kubeStatus(parsePlace('prod/payments/web'), f, units, { now: NOW, progressAt: NOW - 1000, stalledMs: 1, following: null, restarted: null, code: null })]
      return units.map(u => notOneOf(u.tone, TONES, 'a pod’s tone')).find(Boolean) || unclean(all)
    })
  }

  async function dockers(r) {
    notes.docker++
    shown = ''
    const w = /** @type {any} */ (world(r, [['ps', DOCKER], ['inspect', 'abc|running|2026-12-26T10:00:00Z|0|false|2\n']]))
    return guarded(async () => {
      const all = await docker.containers(w)
      const units = all.map(c => docker.unitOf(c, all))
      const place = parsePlace('local/shop')
      const states = [...(await docker.inspect(w, ['abc'])).values()]
      return units.map(u => notOneOf(u.tone, TONES, 'a container’s tone')).find(Boolean) || unclean([units, states, docker.dockerStatus(place, docker.inPlace(all, place), all, NOW, null), all.map(c => docker.originOf(c, all))])
    })
  }

  function watch(r) {
    notes.watch++
    const out = []
    const filter = new Filter({ match: [r.pick(['boom', '^x'])], ignore: ['health'], only_match: r.chance(0.2), dedup: 60 }, l => void out.push(l), { trace: 5, line: 300, flood: 20 }, () => out.length)
    const chunk = Buffer.from(Array.from({ length: 1 + r.int(8) }, () => lineOf(r)).join(r.pick(['\n', '\r\n', '\r'])))
    shown = JSON.stringify(chunk.toString())
    const reader = new Raw(l => filter.feed('web', l))
    const cut = r.int(chunk.length + 1)
    reader.push(chunk.subarray(0, cut))
    reader.push(chunk.subarray(cut))
    reader.end()
    filter.flushRepeats()
    const odd = out.find(l => /[\r\n]/.test(l))
    return odd === undefined ? '' : `the watcher printed an event that is not one line: ${JSON.stringify(odd)}`
  }

  function secrets(r) {
    notes.secrets++
    const value = `${r.pick(['s3cret', 'p@ss w/rd+', 'é😀key', '"quoted"', 'aaaa'])}${r.int(1000)}`
    const form = r.pick([v => v, v => encodeURIComponent(v), v => JSON.stringify(v).slice(1, -1), v => Buffer.from(v).toString('base64'), v => Buffer.from(`me:${v}`).toString('base64')])(value)
    const whole = Buffer.from(`${lineOf(r)}${form}${lineOf(r)}`)
    shown = JSON.stringify({ value, text: whole.toString() })
    const clean = redactor([{ name: 'API_KEY', value }], ['me'])
    const parts = []
    for (let at = 0; at < whole.length; ) {
      const next = at + 1 + r.int(whole.length > 2000 ? 5000 : 40)
      parts.push(clean.push(whole.subarray(at, next)))
      at = next
    }
    const out = Buffer.concat([...parts, clean.end()]).toString()
    return out.includes(form) ? 'a secret came through in the output' : ''
  }

  return { shown: () => shown, notes: () => notes, run: async r => (await r.pick([lines, lines, queries, places, kubernetes, dockers, watch, secrets])(r)) || null }
}
