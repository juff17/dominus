import { ForgeId, listOf } from '../../core/forge.ts'
import { type JsonRecord as Json, num, rec, records as list, str } from '../../core/json.ts'
import { PipeFrom } from '../../settings/pipe-from.ts'
import { githubPrNumber, githubStarted, gitlabPrNumber, gitlabStarted, minePath } from './mine.ts'
import type { OpenPr, Pipe, PipeHost, PrSource } from './pipelines.ts'

const STARTED_MS = 7 * 24 * 3600_000
const STARTED_READ = 50
const STARTED_MOST = 10

const enc = encodeURIComponent

const pipesIn = (answer: unknown): Json[] => list(listOf(answer, 'pipelines'))
const runsIn = (answer: unknown): Json[] => list(listOf(rec(answer).workflow_runs, 'workflow runs'))

type Client = { call: (forge: ForgeId, host: string, path: string) => Promise<unknown>; now: () => number }

export function refMatches(ref: string, patterns: readonly string[], defaultBranch: string): boolean {
  return patterns.some(p => {
    if (p === 'default branch') return ref === defaultBranch
    const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
    return re.test(ref)
  })
}

function latestPerRef<T extends Json>(
  items: readonly T[],
  refOf: (x: T) => string,
  keyOf: (x: T) => string,
  keep: (ref: string) => boolean,
  most = 5,
): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const x of items) {
    const ref = refOf(x)
    if (!ref || !keep(ref) || seen.has(keyOf(x))) continue
    seen.add(keyOf(x))
    out.push(x)
    if (out.length >= most) break
  }
  return out
}

function newestFirst(lists: readonly Json[][]): Json[] {
  const byId = new Map<number, Json>()
  for (const l of lists) for (const x of l) if (!byId.has(num(x.id))) byId.set(num(x.id), x)
  return [...byId.values()].sort((a, b) => num(b.id) - num(a.id))
}

export type Found = { project: string; id: number; from: PipeFrom[]; raw: Json | null; pr: string; prRef: string; isTag: boolean; isBrief: boolean; had?: Pipe }

const found = (project: string, from: readonly PipeFrom[], raw: Json, more: Partial<Found> = {}): Found => ({ project, id: num(raw.id), from: [...from], raw, pr: '', prRef: '', isTag: false, isBrief: false, ...more })

export async function gitlabBranches(c: Client, host: string, project: string, refs: readonly string[]): Promise<Found[]> {
  const p = `projects/${enc(project)}`
  const info = rec(await c.call(ForgeId.Gl, host, p))
  const main = str(info.default_branch)
  const recent = pipesIn(await c.call(ForgeId.Gl, host, `${p}/pipelines?per_page=30`))
  const onMain = main && refs.includes('default branch') ? pipesIn(await c.call(ForgeId.Gl, host, `${p}/pipelines?ref=${enc(main)}&per_page=5`)) : []
  const tagged = refs.some(r => r !== 'default branch') ? pipesIn(await c.call(ForgeId.Gl, host, `${p}/pipelines?scope=tags&per_page=30`)) : []
  const tags = new Set(tagged.map(x => num(x.id)))
  const kept = latestPerRef(newestFirst([recent, onMain, tagged]), x => str(x.ref), x => str(x.ref), ref => refMatches(ref, refs, main))
  return kept.map(x => found(project, [PipeFrom.Branches], x, { isTag: tags.has(num(x.id)) }))
}

export async function githubBranches(c: Client, host: string, project: string, refs: readonly string[]): Promise<Found[]> {
  const r = `repos/${project}`
  const main = str(rec(await c.call(ForgeId.Gh, host, r)).default_branch)
  const runs = runsIn(await c.call(ForgeId.Gh, host, `${r}/actions/runs?per_page=30`))
  const onMain = main && refs.includes('default branch') ? runsIn(await c.call(ForgeId.Gh, host, `${r}/actions/runs?branch=${enc(main)}&exclude_pull_requests=true&per_page=10`)) : []
  const kept = latestPerRef(newestFirst([runs, onMain]), x => str(x.head_branch), runKey, ref => refMatches(ref, refs, main))
  return kept.map(x => found(project, [PipeFrom.Branches], x))
}

const runKey = (x: Json): string => `${str(x.head_branch)}\t${str(x.name)}`

export async function startedIn(c: Client, forge: ForgeId, host: string, project: string, me: string): Promise<Found[]> {
  const answer = await c.call(forge, host, minePath(forge, project, me, c.now() - STARTED_MS, STARTED_READ))
  const isGitlab = forge === ForgeId.Gl
  const mine = newestFirst([isGitlab ? gitlabStarted(pipesIn(answer), me) : githubStarted({ workflow_runs: runsIn(answer) }, me)])
  const kept = latestPerRef(mine, x => str(isGitlab ? x.ref : x.head_branch), isGitlab ? x => str(x.ref) : runKey, () => true, STARTED_MOST)
  return kept.map(x => {
    const n = isGitlab ? gitlabPrNumber(x) : githubPrNumber(x)
    if (!n) return found(project, [PipeFrom.Started], x)
    const pr = isGitlab ? str(x.web_url).replace(/\/pipelines\/\d+.*$/, `/merge_requests/${n}`) : str(x.html_url).replace(/\/actions\/runs\/\d+.*$/, `/pull/${n}`)
    return found(project, [PipeFrom.Started], x, { pr, prRef: `${isGitlab ? '!' : '#'}${n}` })
  })
}

export async function onPr(c: Client, host: string, pr: PrSource): Promise<Found[]> {
  if (pr.forge === ForgeId.Gl) {
    const [latest] = pipesIn(await c.call(ForgeId.Gl, host, `projects/${enc(pr.project)}/merge_requests/${pr.number}/pipelines?per_page=1`))
    return latest ? [found(pr.project, pr.from, latest, { pr: pr.url, prRef: `!${pr.number}`, isBrief: true })] : []
  }
  const r = `repos/${pr.project}`
  const sha = pr.sha || str(rec(rec(await c.call(ForgeId.Gh, host, `${r}/pulls/${pr.number}`)).head).sha)
  if (!sha) return []
  const runs = runsIn(await c.call(ForgeId.Gh, host, `${r}/actions/runs?head_sha=${sha}&per_page=10`))
  return latestPerRef(runs, x => str(x.head_branch) || sha, x => str(x.name), () => true).map(x => found(pr.project, pr.from, x, { pr: pr.url, prRef: `#${pr.number}` }))
}

export const keptFrom = (before: PipeHost | undefined, from: readonly PipeFrom[], isIts: (p: Pipe) => boolean): Found[] =>
  (before?.pipes ?? [])
    .filter(p => p.from.some(f => from.includes(f)) && isIts(p))
    .map(had => ({ project: had.project, id: had.id, from: had.from.filter(f => from.includes(f)), raw: null, pr: had.pr, prRef: had.prRef, isTag: had.trigger === 'tag', isBrief: false, had }))

export function merged(all: readonly Found[]): Found[] {
  const out = new Map<string, Found>()
  for (const f of all) {
    const key = `${f.project}:${f.id}`.toLowerCase()
    const had = out.get(key)
    if (!had) {
      out.set(key, f)
      continue
    }
    const raw = had.raw && !had.isBrief ? had : f.raw ? f : had
    const pr = had.pr ? had : f
    out.set(key, { ...had, from: [...new Set([...had.from, ...f.from])], raw: raw.raw, isBrief: raw.isBrief, pr: pr.pr, prRef: pr.prRef, isTag: had.isTag || f.isTag, had: had.had ?? f.had })
  }
  return [...out.values()]
}

const shaOf = (f: Found): string => str(f.raw?.sha) || str(f.raw?.head_sha) || (f.had?.sha ?? '')
const nameOf = (f: Found): string => str(f.raw?.name) || (f.had?.name ?? '')

export const branchKey = (project: string, branch: string): string => `${project}\t${branch}`.toLowerCase()

export function onOpenPr(f: Found, open: ReadonlyMap<string, OpenPr>): Found {
  if (f.pr || f.isTag || f.from.includes(PipeFrom.Branches)) return f
  const branch = str(f.raw?.ref) || str(f.raw?.head_branch) || (f.had?.ref ?? '')
  const pr = open.get(branchKey(f.project, branch))
  return pr ? { ...f, pr: pr.url, prRef: pr.prRef } : f
}

export function newestPerPr(all: readonly Found[], forge: ForgeId): Found[] {
  const groups = new Map<string, Found[]>()
  for (const f of all) if (f.pr) groups.set(f.pr.toLowerCase(), [...(groups.get(f.pr.toLowerCase()) ?? []), f])
  const kept = new Map<Found, Found>()
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => b.id - a.id)
    const from = [...new Set(sorted.flatMap(f => f.from))]
    const seen = new Set<string>()
    for (const f of sorted) {
      const isCurrent = f === sorted[0] || (forge === ForgeId.Gh && shaOf(f) === shaOf(sorted[0]) && !seen.has(nameOf(f)))
      seen.add(nameOf(f))
      if (isCurrent) kept.set(f, { ...f, from })
    }
  }
  return all.flatMap(f => (f.pr ? (kept.get(f) ?? []) : f))
}
