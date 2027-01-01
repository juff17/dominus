import { errorMessage } from '../../core/log.ts'
import type { LogLine } from '../../core/logline.ts'
import { type Container, containers, dockerStatus, found, inPlace, shortOf, toneOf, unitOf, upCount } from './docker.ts'
import { MOST_FOLLOWED, ageText, allowed, clusterEvents, contexts, kubeStatus, namespaces, onePod, podContainers, pods, workload, workloadSegment, workloads } from './kube.ts'
import { LOCAL, type Place, PlaceError, SourceId, childOf, hasBelow, isReadable, levelOf, nameOf, sayPath, textOf } from '../../core/log-place.ts'
import { type Found, type SearchAsk, earlier, reach, search } from './search.ts'
import { type Listener, Stream } from './stream.ts'
import { type Choice, type Choices, type ClusterEvent, type Status, Tone, type Unit, type UnitGroup } from './types.ts'
import { LogProblem, type LogWorld } from './world.ts'

const MOST_FOUND = 30_000
const REACH_MS = 5 * 60_000
const PODS_SHOWN = 20
const TROUBLED_ASKED = 3

export type Details = { status: Status; groups: UnitGroup[]; events: ClusterEvent[]; eventsProblem: string | null }
export type LogHub = {
  open: (place: Place, listener: Listener) => { stream: Stream; close: () => void }
  streamOf: (place: Place) => Stream | undefined
  find: (ref: string) => LogLine | undefined
  remember: (lines: readonly LogLine[]) => void
  choices: (place: Place | null) => Promise<Choices>
  details: (place: Place, o: { pods: boolean; events: boolean; find: string }) => Promise<Details>
  search: (place: Place, ask: SearchAsk) => Promise<Found>
  earlier: (place: Place, before: number, limit: number, ask: Pick<SearchAsk, 'query' | 'levels'>) => Promise<Found>
  reach: (place: Place) => Promise<number | null>
  codeOf: (place: Place) => string | null
  opened: () => string[]
  close: () => void
}

const TONE_RANK: Record<Tone, number> = { bad: 0, warn: 1, ok: 2, off: 3 }

function groupUnits(units: readonly Unit[], find = '', newest = ''): UnitGroup[] {
  const q = find.trim().toLowerCase()
  const by = new Map<string, Unit[]>()
  for (const u of units) if (!q || u.pod.toLowerCase().includes(q)) by.set(u.group, [...(by.get(u.group) ?? []), u])
  return [...by.entries()]
    .map(([id, list]): UnitGroup => {
      const first = list[0] as Unit
      const shown = [...list].sort((a, b) => b.restarts - a.restarts || a.ageS - b.ageS).slice(0, PODS_SHOWN)
      return {
        id,
        name: first.groupName,
        tone: first.tone,
        count: list.length,
        pods: shown.map(u => ({ pod: u.pod, short: u.short, say: [u.say, newest && u.hash && u.hash !== newest ? 'old version' : ''].filter(Boolean).join(', '), age: ageText(u.ageS) })),
      }
    })
    .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || b.count - a.count)
}

const choice = (place: Place | null, id: string, o: Partial<Choice> & { source?: Place['source'] }): Choice => {
  const child: Place = place ? childOf(place, id) : { source: o.source ?? SourceId.Kubernetes, path: [id] }
  return { id, path: textOf(child), name: o.name ?? nameOf(id), sub: o.sub ?? '', meta: o.meta ?? '', tone: o.tone ?? Tone.Ok, isOpenable: hasBelow(child), isReadable: isReadable(child) }
}

const worst = (list: readonly Container[]): Tone => list.map(toneOf).sort((a, b) => TONE_RANK[a] - TONE_RANK[b])[0] ?? Tone.Off
const groupBy = <T>(list: readonly T[], key: (x: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>()
  for (const x of list) out.set(key(x), [...(out.get(key(x)) ?? []), x])
  return out
}

export function logHub(w: LogWorld, kubeFolder: () => string | null): LogHub {
  const streams = new Map<string, { stream: Stream; leave: NodeJS.Timeout | null }>()
  const remembered = new Map<string, LogLine>()
  const reaches = new Map<string, { at: number; value: Promise<number | null> }>()
  const reachable = new Map<string, string>()

  const codeOf = (place: Place): string | null => (place.source === SourceId.Docker ? (streams.get(textOf(place))?.stream.status?.code ?? null) : kubeFolder())

  function open(place: Place, listener: Listener): { stream: Stream; close: () => void } {
    if (!isReadable(place)) throw new PlaceError(`${sayPath(place.path)} holds more than one service: go down to one`)
    const key = textOf(place)
    let entry = streams.get(key)
    if (entry?.stream.isDead) {
      if (entry.leave) clearTimeout(entry.leave)
      entry.stream.close()
      streams.delete(key)
      entry = undefined
    }
    if (!entry) {
      entry = { stream: new Stream(place, w, kubeFolder, remember), leave: null }
      streams.set(key, entry)
    }
    if (entry.leave) clearTimeout(entry.leave)
    entry.leave = null
    const mine = entry
    const off = mine.stream.listen(listener)
    let isOpen = true
    return {
      stream: mine.stream,
      close: () => {
        if (!isOpen) return
        isOpen = false
        off()
        if (mine.stream.listening || mine.leave) return
        mine.leave = setTimeout(() => {
          if (streams.get(key) === mine) streams.delete(key)
          mine.stream.close()
        }, w.timing.linger)
        mine.leave.unref()
      },
    }
  }

  const find = (ref: string): LogLine | undefined => {
    for (const { stream } of streams.values()) {
      const l = stream.find(ref)
      if (l) return l
    }
    return remembered.get(ref)
  }

  const remember = (lines: readonly LogLine[]): void => {
    for (const l of lines) {
      remembered.delete(l.ref)
      remembered.set(l.ref, l)
    }
    for (const ref of remembered.keys()) {
      if (remembered.size <= MOST_FOUND) break
      remembered.delete(ref)
    }
  }

  async function wheres(): Promise<Choices> {
    let problem: string | null = null
    let local: Choice
    try {
      const all = await containers(w)
      local = choice(null, LOCAL, { source: SourceId.Docker, sub: 'Docker on this machine', meta: upCount(all), tone: all.some(c => c.state === 'running') ? Tone.Ok : Tone.Off })
    } catch (err) {
      local = choice(null, LOCAL, { source: SourceId.Docker, sub: err instanceof Error ? err.message : '', tone: Tone.Off })
    }
    let names: string[] = []
    try {
      names = await contexts(w)
    } catch (err) {
      if (!(err instanceof LogProblem)) throw err
      problem = err.message
    }
    return { path: '', level: 'Where', problem, note: 'Other sources, such as ECS or Loki, will be listed here too.', choices: [local, ...names.map(n => choice(null, n, { sub: 'kubectl context', meta: reachable.get(n) ?? '', tone: reachable.get(n) === 'not connected' ? Tone.Off : Tone.Ok }))] }
  }

  async function dockerChoices(place: Place): Promise<Choice[]> {
    const all = await containers(w)
    if (place.path.length === 1) {
      return [...groupBy(all, c => c.project)]
        .map(([project, list]) => choice(place, project, { sub: list.find(c => c.folder)?.folder ?? '', meta: upCount(list), tone: list.some(c => c.state === 'running') ? (worst(list) === Tone.Bad ? Tone.Bad : Tone.Ok) : Tone.Off }))
        .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || a.name.localeCompare(b.name))
    }
    const here = found(inPlace(all, place), place)
    if (place.path.length === 2) return [...groupBy(here, c => c.service)].map(([service, list]) => ({ ...choice(place, service, { sub: list[0]?.image ?? '', meta: list.length > 1 ? upCount(list) : (list[0]?.says ?? ''), tone: worst(list) }), isOpenable: list.length > 1 }))
    return here.map(c => choice(place, c.name, { name: shortOf(c, all), sub: c.name, meta: c.says, tone: toneOf(c) }))
  }

  async function kubeChoices(place: Place): Promise<Choice[]> {
    const [context = '', namespace = '', seg = '', pod] = place.path
    await allowed(w, context)
    if (place.path.length === 1) {
      try {
        const names = await namespaces(w, context)
        reachable.set(context, `${names.length} namespace${names.length === 1 ? '' : 's'}`)
        return names.map(n => choice(place, n, { tone: Tone.Off }))
      } catch (err) {
        reachable.set(context, 'not connected')
        throw err
      }
    }
    if (place.path.length === 2) return (await workloads(w, context, namespace)).map(x => choice(place, workloadSegment(x), { sub: x.kind, meta: x.meta, tone: x.tone }))
    if (place.path.length === 3) {
      const f = await workload(w, context, namespace, seg)
      const units = await pods(w, context, namespace, f)
      return [...units]
        .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || a.ageS - b.ageS)
        .slice(0, 200)
        .map(u => choice(place, u.pod, { name: u.short, sub: u.pod, meta: u.say || u.groupName.toLowerCase(), tone: u.tone }))
    }
    return (await podContainers(w, context, namespace, pod ?? '')).map(c => choice(place, c.name, { sub: c.isInit ? 'init container' : '', tone: Tone.Off }))
  }

  async function choices(place: Place | null): Promise<Choices> {
    if (!place) return wheres()
    const base = { path: textOf(place), level: levelOf(place, 1), note: '' }
    try {
      return { ...base, choices: place.source === SourceId.Docker ? await dockerChoices(place) : await kubeChoices(place), problem: null }
    } catch (err) {
      if (!(err instanceof LogProblem || err instanceof PlaceError)) throw err
      return { ...base, choices: [], problem: err.message }
    }
  }

  async function details(place: Place, o: { pods: boolean; events: boolean; find: string }): Promise<Details> {
    if (!isReadable(place)) throw new PlaceError(`${sayPath(place.path)} holds more than one service: go down to one`)
    const now = w.now()
    const live = streams.get(textOf(place))?.stream.status ?? null
    if (place.source === SourceId.Docker) {
      const all = await containers(w)
      const here = found(inPlace(all, place), place)
      return { status: live ?? dockerStatus(place, here, all, now, null), groups: o.pods ? groupUnits(here.map(c => unitOf(c, all)), o.find) : [], events: [], eventsProblem: null }
    }
    const [context = '', namespace = '', seg = '', podName] = place.path
    await allowed(w, context)
    const f = podName ? null : await workload(w, context, namespace, seg)
    const units = f ? await pods(w, context, namespace, f) : [await onePod(w, context, namespace, podName ?? '', seg)]
    const of = units.reduce((n, u) => n + u.containers, 0)
    const status = live ?? kubeStatus(place, f, units, { now, progressAt: f?.progressAt || now, stalledMs: w.timing.stalled, following: of > MOST_FOLLOWED ? { n: MOST_FOLLOWED, of } : null, restarted: null, code: kubeFolder() })
    const troubled = units.filter(u => u.tone === Tone.Bad || u.tone === Tone.Warn).slice(0, TROUBLED_ASKED)
    let events: ClusterEvent[] = []
    let eventsProblem: string | null = null
    if (o.events) {
      try {
        events = await clusterEvents(w, context, namespace, [...(f ? [f.name] : []), ...troubled.map(u => u.pod), ...(podName && !troubled.length ? [podName] : [])])
      } catch (err) {
        eventsProblem = errorMessage(err)
        w.log.warn('cluster events not read', { path: textOf(place), err: eventsProblem })
      }
    }
    const newest = f?.rollout ? ([...units].sort((a, b) => a.ageS - b.ageS)[0]?.hash ?? '') : ''
    return { status, groups: o.pods ? groupUnits(units, o.find, newest) : [], events: events.slice(0, 20), eventsProblem }
  }

  const keep = async (work: Promise<Found>): Promise<Found> => {
    const r = await work
    remember(r.lines)
    return r
  }

  return {
    open,
    streamOf: place => streams.get(textOf(place))?.stream,
    find,
    remember,
    choices,
    details,
    search: (place, ask) => keep(search(place, w, ask)),
    earlier: (place, before, limit, ask) => keep(earlier(place, w, before, limit, ask.query, ask.levels)),
    reach: place => {
      const key = textOf(place)
      for (const [k, r] of reaches) if (Math.abs(w.now() - r.at) >= REACH_MS) reaches.delete(k)
      const had = reaches.get(key)
      if (had && Math.abs(w.now() - had.at) < REACH_MS) return had.value
      const value = reach(place, w).catch((err: unknown) => {
        w.log.warn('how far logs go back not read', { path: key, err: errorMessage(err) })
        reaches.delete(key)
        return null
      })
      reaches.set(key, { at: w.now(), value })
      return value
    },
    codeOf,
    opened: () => [...streams.keys()],
    close: () => {
      for (const { stream, leave } of streams.values()) {
        if (leave) clearTimeout(leave)
        stream.close()
      }
      streams.clear()
    },
  }
}
