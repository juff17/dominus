import { appendFileSync, existsSync, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'

const print = text => {
  const bytes = Buffer.from(text)
  for (let at = 0; at < bytes.length; ) at += writeSync(1, bytes, at)
}
const DIR = process.env.FAKE_LOGS_DIR ?? ''
const argv = process.argv.slice(2)
if (process.env.FAKE_LOGS_CALLS) appendFileSync(process.env.FAKE_LOGS_CALLS, `${JSON.stringify(['kubectl', ...argv])}\n`)
const cluster = () => JSON.parse(readFileSync(join(DIR, 'cluster.json'), 'utf8'))

const flags = {}
const words = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  const m = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(a)
  if (m) flags[m[1]] = m[2] ?? true
  else if (a === '-o') flags.output = argv[++i]
  else words.push(a)
}
const die = (msg, code = 1) => {
  process.stderr.write(`${msg}\n`)
  process.exit(code)
}
const KNOWN = ['kubeconfig', 'context', 'namespace', 'request-timeout', 'no-headers', 'ignore-not-found', 'selector', 'label-columns', 'sort-by', 'field-selector', 'all-containers', 'container', 'max-log-requests', 'timestamps', 'prefix', 'ignore-errors', 'follow', 'previous', 'since-time', 'tail', 'output']
for (const f of Object.keys(flags)) if (!KNOWN.includes(f)) die(`error: unknown flag: --${f}`)
const say = s => print(s.endsWith('\n') || !s ? s : `${s}\n`)

const age = ms => {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (s < 120) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 10) return s % 60 ? `${m}m${s % 60}s` : `${m}m`
  if (m < 180) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 8) return m % 60 ? `${h}h${m % 60}m` : `${h}h`
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`
}
const table = rows => {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(r => String(r[i]).length)))
  return `${rows.map(r => r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(widths[i] + 3))).join('')).join('\n')}\n`
}

if (words[0] === 'config') {
  say(cluster().contexts.join('\n'))
  process.exit(0)
}

const context = flags.context
const namespace = flags.namespace
const c = cluster()
if (!c.contexts.includes(context)) die(`error: context "${context}" does not exist`)
if (c.down?.includes(context)) die('Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout')
if (c.locked?.includes(context)) die('error: You must be logged in to the server (Unauthorized)')

const here = () => cluster().workloads?.[`${context}/${namespace}`] ?? []
const podsOf = w => {
  if (!w.many) return w.pods ?? []
  const out = []
  for (let i = 0; i < w.many; i++) {
    const bad = i < (w.bad ?? 0)
    const starting = !bad && i < (w.bad ?? 0) + (w.starting ?? 0)
    out.push({ name: `${w.name}-${w.hash}-${i.toString(36).padStart(5, '0')}`, ready: [bad || starting ? 0 : 1, 1], status: bad ? 'CrashLoopBackOff' : starting ? 'ContainerCreating' : 'Running', restarts: bad ? 3 + (i % 7) : 0, made: Date.now() - (i + 1) * 1000, hash: w.hash, containers: ['worker'] })
  }
  return out
}
const labelOf = w => (w.kind === 'CronJob' ? { 'job-name': w.jobs?.at(-1) } : { app: w.name })
const matchesSelector = (w, sel) => {
  const want = /^job-name in \((.*)\)$/.exec(sel)
  if (want) return w.kind === 'CronJob' && want[1].split(',').some(j => w.jobs?.includes(j))
  return sel === `app=${w.name}` && w.kind !== 'CronJob'
}
const bySelector = sel => here().filter(w => matchesSelector(w, sel)).flatMap(podsOf)
const objectOf = w => {
  const n = w.many ?? w.replicas ?? (w.pods ?? []).length
  const ready = w.many ? w.many - (w.bad ?? 0) - (w.starting ?? 0) : podsOf(w).filter(p => p.ready[0] >= p.ready[1] && p.status === 'Running').length
  const template = { spec: { containers: [{ name: 'worker', image: w.image ?? 'app:1.0' }] } }
  const status =
    w.kind === 'DaemonSet'
      ? { desiredNumberScheduled: n, numberReady: ready, updatedNumberScheduled: w.updated ?? n, numberAvailable: ready, observedGeneration: 1 }
      : w.kind === 'CronJob'
        ? { lastScheduleTime: '2026-12-16T02:00:00Z' }
        : { replicas: w.total ?? podsOf(w).length, readyReplicas: ready, updatedReplicas: w.updated ?? n, availableReplicas: ready, observedGeneration: 1, ...(w.kind === 'Deployment' ? { conditions: [{ type: 'Progressing', status: 'True', reason: w.progress?.reason ?? 'NewReplicaSetAvailable', lastUpdateTime: new Date(w.progress?.at ?? Date.now() - 3600_000).toISOString() }] } : {}) }
  return {
    apiVersion: 'apps/v1',
    kind: w.kind,
    metadata: { name: w.name, generation: 1 },
    spec: { ...(w.kind === 'DaemonSet' || w.kind === 'CronJob' ? {} : { replicas: n }), selector: { matchLabels: labelOf(w) }, ...(w.kind === 'CronJob' ? { jobTemplate: { spec: { template } } } : { template }) },
    status,
  }
}

const KINDS = { deployment: 'Deployment', deployments: 'Deployment', statefulset: 'StatefulSet', statefulsets: 'StatefulSet', daemonset: 'DaemonSet', daemonsets: 'DaemonSet', cronjob: 'CronJob', cronjobs: 'CronJob', job: 'Job', jobs: 'Job' }
const NONE = '<none>'
const iso = at => (at ? new Date(at).toISOString() : null)
const columns = objects => {
  const paths = String(flags.output).replace('custom-columns=', '').split(',').map(c => c.slice(c.indexOf(':.') + 2).split(/[.[\]]+/).filter(Boolean))
  return objects.length ? table(objects.map(o => paths.map(path => path.reduce((v, k) => v?.[k], o) ?? NONE))) : ''
}

if (words[0] === 'get') {
  const [, what, name] = words
  if (what === 'namespaces') {
    if (c.forbidden?.includes(context)) die(`Error from server (Forbidden): namespaces is forbidden: User "dev" cannot list resource "namespaces" in API group "" at the cluster scope`)
    say(`${(c.namespaces[context] ?? []).join('\n')}\n`)
  } else if (what === 'pods') {
    const list = flags.selector ? bySelector(flags.selector) : here().flatMap(podsOf).filter(p => p.name === name)
    if (!list.length) process.exit(0)
    const labels = flags['label-columns'] ? ['POD-TEMPLATE-HASH', 'CONTROLLER-REVISION-HASH'] : []
    say(table([['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE', ...labels], ...list.map(p => [p.name, p.ready.join('/'), p.status, p.restarts ? `${p.restarts} (${age(p.last?.at ?? p.made)} ago)` : 0, age(p.made), ...(labels.length ? [p.hash ?? '', ''] : [])])]))
  } else if (what === 'pod') {
    const p = here().flatMap(podsOf).find(x => x.name === name)
    if (!p) flags['ignore-not-found'] ? process.exit(0) : die(`Error from server (NotFound): pods "${name}" not found`)
    if (c.slowPod) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, c.slowPod)
    if (String(flags.output).includes('lastState')) say(p.containers.map((n, i) => `${n}|${p.restarts}|${i ? '' : (p.last?.reason ?? '')}|${i ? '' : (p.last?.exit ?? '')}|${i || !p.last ? '' : new Date(p.last.at).toISOString()}`).join('\n'))
    else say([...(p.init ?? []).map(n => `${n}\tinit`), ...p.containers.map(n => `${n}\t`)].join('\n'))
  } else if (what === 'events') {
    const about = /involvedObject\.name=(.*)$/.exec(flags['field-selector'] ?? '')?.[1]
    const list = (c.events ?? []).filter(e => e.about === about)
    if (c.noEvents?.includes(context)) die('Error from server (Forbidden): events is forbidden: User "dev" cannot list resource "events" in API group ""')
    if (flags.output !== 'json') die('error: events are asked for as json')
    say(JSON.stringify({ kind: 'List', items: list.map(e => ({ type: e.type, reason: e.reason, message: e.text, count: e.isScheduler ? null : (e.n ?? 1), lastTimestamp: e.isScheduler ? null : iso(e.at), eventTime: e.isScheduler ? iso(e.at) : null, metadata: { creationTimestamp: iso(e.at) } })) }))
  } else if (what === 'jobs' && String(flags.output).startsWith('custom-columns')) {
    say(columns(here().filter(w => w.kind === 'CronJob').flatMap(w => (w.jobs ?? []).map(name => ({ metadata: { name, ownerReferences: [{ kind: 'CronJob', name: w.name }] } })))))
  } else if (name) {
    const kinds = what.split(',').map(k => KINDS[k])
    const list = here().filter(w => w.name === name && kinds.includes(w.kind))
    if (!list.length) process.exit(0)
    say(JSON.stringify(kinds.length > 1 ? { kind: 'List', items: list.map(objectOf) } : objectOf(list[0])))
  } else {
    const kinds = what.split(',').map(k => KINDS[k])
    say(columns(here().filter(w => kinds.includes(w.kind)).map(objectOf)))
  }
  process.exit(0)
}

if (words[0] !== 'logs') die(`error: unknown command "${words[0]}" for "kubectl"`)

const list = flags.selector ? bySelector(flags.selector) : here().flatMap(podsOf).filter(p => p.name === words[1])
if (!list.length) flags.selector ? process.exit(0) : die(`Error from server (NotFound): pods "${words[1]}" not found`)
const targets = list.flatMap(p => (flags.container ? [flags.container] : [...(p.init ?? []), ...p.containers]).map(container => ({ p, container })))
if (targets.length > Number(flags['max-log-requests'] ?? 5)) die(`error: you are attempting to follow ${targets.length} log streams, but maximum allowed concurrency is ${flags['max-log-requests'] ?? 5}, use --max-log-requests to increase the limit`)
const from = flags['since-time'] ? Date.parse(flags['since-time']) : 0
const tail = Number(flags.tail ?? (flags.selector ? 10 : -1))
const fileOf = t => join(DIR, context, namespace, t.p.name, `${t.container}${flags.previous ? '.prev' : ''}.log`)
if (c.slowReads && !flags.follow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, c.slowReads)
const live = []
appendFileSync(join(DIR, 'pids'), `${process.pid}\n`)
const refuse = msg => {
  if (flags['ignore-errors']) print(`error: ${msg}\n`)
  else die(`Error from server: ${msg}`)
}
for (const t of targets) {
  if (c.lostPods?.includes(t.p.name)) {
    if (c.slowLoss) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, c.slowLoss)
    refuse('Get "https://10.0.0.9:10250/containerLogs": dial tcp 10.0.0.9:10250: i/o timeout')
    continue
  }
  if (c.noLogs?.includes(context)) {
    refuse(`pods "${t.p.name}" is forbidden: User "dev" cannot get resource "pods/log" in API group "" in the namespace "${namespace}"`)
    continue
  }
  if (/ContainerCreating|Pending|ImagePull|ErrImage|CreateContainer/.test(t.p.status)) {
    refuse(`container "${t.container}" in pod "${t.p.name}" is waiting to start: ${t.p.status}`)
    continue
  }
  const file = fileOf(t)
  if (flags.previous && !existsSync(file)) {
    refuse(`previous terminated container "${t.container}" in pod "${t.p.name}" not found`)
    continue
  }
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const kept = text.split('\n').filter(l => l && (!from || Date.parse(l.slice(0, l.indexOf(' '))) >= Math.floor(from / 1000) * 1000))
  for (const l of tail >= 0 ? kept.slice(-tail || kept.length) : kept) print(`[pod/${t.p.name}/${t.container}] ${l}\n`)
  if (t.p.status === 'Running' && !t.p.init?.includes(t.container)) live.push({ ...t, file, at: text.length, restarts: t.p.restarts })
}
if (!flags.follow || !live.length) process.exit(0)
const parent = process.ppid
setInterval(() => {
  if (process.ppid !== parent) process.exit(0)
  const now = new Map(here().flatMap(w => (w.many ? [] : podsOf(w))).map(p => [p.name, p]))
  for (const t of [...live]) {
    const text = existsSync(t.file) ? readFileSync(t.file, 'utf8') : ''
    if (text.length > t.at) {
      const end = text.lastIndexOf('\n') + 1
      for (const l of text.slice(t.at, end).split('\n').filter(Boolean)) print(`[pod/${t.p.name}/${t.container}] ${l}\n`)
      t.at = end
    }
    const p = now.get(t.p.name)
    if (!cluster().workloads?.[`${context}/${namespace}`]?.some(w => w.many) && (!p || p.restarts !== t.restarts || p.made !== t.p.made || p.status !== 'Running')) live.splice(live.indexOf(t), 1)
  }
  if (!live.length) process.exit(0)
}, 60)
