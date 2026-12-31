import { createHash } from 'node:crypto'
import { type Logger, errorMessage, warnOnce } from '../core/log.ts'
import type { Api } from '../server/endpoint.ts'
import type { Resource } from '../server/module.ts'
import type { DependsOn, Topic } from '../server/topics.ts'

type Version = { whole: string; items: ReadonlyMap<string, string> }
export type StaleReads = {
  look: () => string[]
  touch: (topic: Topic, id?: string) => void
  readsOf: (topic: Topic, id: string) => string[]
  versionOf: (topic: Topic) => string
}
type Read = { path: string; dependsOn: readonly DependsOn[] }

const hash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 12)
const NONE: Version = { whole: '', items: new Map() }

const readsIn = (apis: readonly Api[]): Read[] =>
  apis.flatMap(a => Object.entries(a)).flatMap(([name, e]) => (name.startsWith('GET ') && e.dependsOn?.length ? [{ path: name.slice(4), dependsOn: e.dependsOn }] : []))

function versionFrom(v: unknown): Version {
  if (!(v instanceof Map)) return { whole: hash(JSON.stringify(v) ?? ''), items: new Map() }
  return { whole: hash(JSON.stringify([...v])), items: v }
}

const idsBetween = (was: Version, now: Version): string[] => [...new Set([...was.items.keys(), ...now.items.keys()])].filter(id => was.items.get(id) !== now.items.get(id))

export function staleReads({ apis, resources, log }: { apis: readonly Api[]; resources: () => readonly Resource[]; log: Logger }): StaleReads {
  const reads = readsIn(apis)
  let last = new Map<Topic, Version>()
  let touched = new Map<Topic, Set<string>>()

  const versionNow = ({ topic, version }: Resource): Version => {
    try {
      return versionFrom(version())
    } catch (err) {
      warnOnce(log, 'resource version unreadable', err, { path: topic })
      return { whole: `x${hash(errorMessage(err))}`, items: new Map() }
    }
  }

  const namesFor = ({ path, dependsOn }: Read, changed: ReadonlyMap<Topic, readonly string[]>): string[] =>
    dependsOn.flatMap(d => {
      const [topic, item] = d.split('/') as [Topic, string | undefined]
      const ids = changed.get(topic)
      if (!ids) return []
      return item ? ids.map(id => path.replace(item, encodeURIComponent(id))) : [path]
    })

  return {
    look: () => {
      const now = new Map(resources().map(r => [r.topic, versionNow(r)]))
      const changed = new Map<Topic, readonly string[]>()
      for (const [topic, v] of now) {
        const was = last.get(topic) ?? NONE
        if (was.whole !== v.whole) changed.set(topic, idsBetween(was, v))
      }
      for (const [topic, ids] of touched) changed.set(topic, [...new Set([...(changed.get(topic) ?? []), ...ids])])
      last = now
      touched = new Map()
      return [...new Set(reads.flatMap(r => namesFor(r, changed)))]
    },
    touch: (topic, id) => {
      const ids = touched.get(topic) ?? new Set()
      if (id !== undefined) ids.add(id)
      touched.set(topic, ids)
    },
    readsOf: (topic, id) => reads.flatMap(r => namesFor(r, new Map([[topic, [id]]]))),
    versionOf: topic => last.get(topic)?.whole ?? '',
  }
}
