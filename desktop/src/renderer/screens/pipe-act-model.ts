import type { Tally } from '../../../../backend/clients/forge/tally.ts'
import { Tone } from '../states.ts'
import type { Pipeline, Pr } from '../../../../backend/services/monitors/api.ts'
import { type Said, statusOf } from './wheel-model.ts'
import { isHeadPipe } from '../../../../backend/clients/forge/head-pipe.ts'

type Broken = Pipeline['broken'][number]
type Gate = Pipeline['gates'][number]
export type Act =
  | { kind: 'retry'; jobs: { pipe: Pipeline; job: Broken }[]; isProduction: boolean }
  | { kind: 'undo'; ids: string[] }
  | { kind: 'run'; pipe: Pipeline; gate: Gate; isProduction: boolean }

const GITHUB = 'gh'
const LIVE: ReadonlySet<string> = new Set(['running', 'pending', 'manual'])
export const isLive = (p: Pick<Pipeline, 'state' | 'forge'>): boolean => LIVE.has(p.state) && (p.state !== 'manual' || p.forge === GITHUB)
const gateOf = (pipes: readonly Pipeline[]): { pipe: Pipeline; gate: Gate } | undefined => pipes.flatMap(pipe => pipe.gates.filter(g => !g.isSkipped).map(gate => ({ pipe, gate })))[0]

export function actOf(tally: Tally, pipes: readonly Pipeline[]): Act | null {
  const { state } = statusOf(tally)
  if (state === 'failed') {
    const all = pipes.flatMap(pipe => pipe.broken.map(job => ({ pipe, job })))
    const jobs = all.filter(x => !x.job.scheduled)
    if (jobs.length) return { kind: 'retry', jobs, isProduction: jobs.some(x => x.job.isProduction) }
    const ids = all.flatMap(x => (x.job.scheduled ? [x.job.scheduled] : []))
    return ids.length ? { kind: 'undo', ids } : null
  }
  const held = state === 'manual' ? gateOf(pipes) : undefined
  return held ? { kind: 'run', ...held, isProduction: held.gate.isProduction === true } : null
}

export function saidOf(tally: Tally, pipes: readonly Pipeline[]): Said {
  const said = statusOf(tally, gateOf(pipes)?.gate.name)
  if (actOf(tally, pipes)?.kind !== 'undo') return said
  return { ...said, text: `${tally.job} ${tally.failed > 1 ? `and ${tally.failed - 1} more retry` : 'retries'} when the run ends`, tone: Tone.Warn }
}

export type PipeCall = { proposalId: string } | { pipelineKey: string; body: { action: 'retry' | 'cancel'; jobId?: string; prUrl?: string } | { action: 'run'; gateKey: string; prUrl?: string } }
export function callsOf(act: Act, prUrl?: string): PipeCall[] {
  if (act.kind === 'undo') return act.ids.map(proposalId => ({ proposalId }))
  const of = prUrl === undefined ? {} : { prUrl }
  if (act.kind === 'run') return [{ pipelineKey: act.pipe.key, body: { action: 'run', gateKey: act.gate.key, ...of } }]
  const pipes = [...new Set(act.jobs.map(x => x.pipe))]
  return pipes.flatMap((pipe): PipeCall[] => {
    const jobs = act.jobs.filter(x => x.pipe === pipe).map(x => x.job)
    const isAtOnce = jobs.length > 1 && jobs.length === pipe.broken.length && !jobs.some(j => j.isProduction) && !(pipe.forge === GITHUB && isLive(pipe))
    return isAtOnce ? [{ pipelineKey: pipe.key, body: { action: 'retry', ...of } }] : jobs.map(j => ({ pipelineKey: pipe.key, body: { action: 'retry', jobId: j.id, ...of } }))
  })
}

type OfPr = Pick<Pr, 'url' | 'headSha' | 'headPipelineId'>
export const isHeadOf = (pr: OfPr, pipe: Pipeline): boolean => isHeadPipe({ sha: pr.headSha, pipeline: pr.headPipelineId }, pipe)
export const pipesOfPr = (pipes: readonly Pipeline[], pr: OfPr): Pipeline[] => pipes.filter(p => p.pr?.toLowerCase() === pr.url.toLowerCase() && isHeadOf(pr, p))
export const pipesAt = (pipes: readonly Pipeline[], sha: string): Pipeline[] => (sha ? pipes.filter(p => p.sha?.startsWith(sha)) : [])
