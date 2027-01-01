import type { Agent } from '../agents/classify.ts'
import type { Job } from '../core/jobs.ts'
import type { PrRef } from '../core/pr-url.ts'
import type { Handoff } from '../core/prompts/monitor.ts'
import type { Route } from './http.ts'
import type { Topic } from './topics.ts'

export type Resource = { topic: Topic; version: () => unknown }

export type SavedHandoff = Handoff & { session: string }

export type RetriedJob = { id: string; runId: string }

export type Events = {
  'approval settled': { id: string; kind: string; handoff: { url: string; handoff: SavedHandoff } | null; retriedJob: RetriedJob | null }
  'pr opened': PrRef & { id: string; url: string; openedBy: string }
  'agent closed': Agent
  'agent reopened': { id: string; from: string; jobId: string }
}
export type Tell = <E extends keyof Events>(event: E, what: Events[E]) => void
export type Listeners = { readonly [E in keyof Events]?: (what: Events[E]) => void }

export type Module = {
  routes: readonly Route[]
  jobs: readonly Job[]
  resources: readonly Resource[]
  on: readonly Listeners[]
}

export type Part = Pick<Module, 'routes'> & Partial<Module>

export const joined = (...parts: Partial<Module>[]): Module => ({
  routes: parts.flatMap(p => p.routes ?? []),
  jobs: parts.flatMap(p => p.jobs ?? []),
  resources: parts.flatMap(p => p.resources ?? []),
  on: parts.flatMap(p => p.on ?? []),
})

export const resource = (topic: Topic, version: () => unknown): Resource => ({ topic, version })
