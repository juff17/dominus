import { count } from '../../core/coerce.ts'
import { own } from '../../core/own.ts'
import { onPath } from '../../core/forge.ts'
import { type Place, LOOSE, PlaceError, placeText, sayPath } from '../../core/log-place.ts'
import { type Origin, type Status, Tone, type Unit } from './types.ts'
import { LogProblem, type LogWorld, lastLine } from './world.ts'

export type Container = {
  id: string
  name: string
  state: string
  says: string
  image: string
  project: string
  service: string
  folder: string
  n: string
}

const FORMAT = ['{{.ID}}', '{{.Names}}', '{{.State}}', '{{.Status}}', '{{.Image}}', '{{.Label "com.docker.compose.project"}}', '{{.Label "com.docker.compose.service"}}', '{{.Label "com.docker.compose.project.working_dir"}}', '{{.Label "com.docker.compose.container-number"}}'].join('\t')
const RUN_MS = 10_000

export async function containers(w: Pick<LogWorld, 'run'>): Promise<Container[]> {
  if (!onPath('docker')) throw new LogProblem('Docker isn’t installed')
  const r = await w.run(['docker', 'ps', '-a', '--no-trunc', '--format', FORMAT], { timeout: RUN_MS, maxBuffer: 16 << 20 })
  if (!r.ok) throw new LogProblem(r.code === 'ETIMEDOUT' ? 'Docker isn’t answering' : `Docker: ${lastLine(r.err) || 'it can’t be reached'}`)
  return r.out
    .split('\n')
    .filter(Boolean)
    .map(l => {
      const [id = '', name = '', state = '', says = '', image = '', project = '', service = '', folder = '', n = ''] = l.split('\t')
      return { id, name: name.split(',')[0] ?? name, state, says, image, project: project || LOOSE, service: project ? service : (name.split(',')[0] ?? name), folder, n }
    })
}

export function inPlace(all: readonly Container[], place: Place): Container[] {
  const [, project, service, name] = place.path
  return all.filter(c => c.project === project && (!service || c.service === service) && (!name || c.name === name))
}

const STATE_TONE: Record<string, Tone> = { running: Tone.Ok, restarting: Tone.Bad, paused: Tone.Warn, created: Tone.Warn, removing: Tone.Warn, dead: Tone.Bad }
export function toneOf(c: Pick<Container, 'state' | 'says'>): Tone {
  if (c.state === 'exited') return /^Exited \((0|143|137|130)\)/.test(c.says) ? Tone.Off : Tone.Bad
  if (c.state === 'running' && c.says.includes('(unhealthy)')) return Tone.Bad
  return own(STATE_TONE, c.state) ?? Tone.Off
}

export const shortOf = (c: Container, all: readonly Container[]): string => (all.filter(x => x.project === c.project && x.service === c.service).length > 1 && c.n ? `${c.service}-${c.n}` : c.service)

const GROUPS: Record<string, [string, string]> = {
  running: ['ready', 'Up'],
  restarting: ['restarting', 'Restarting'],
  paused: ['paused', 'Paused'],
  created: ['created', 'Not started'],
  exited: ['stopped', 'Stopped'],
  dead: ['dead', 'Dead'],
}

const AGE = /(\d+|an?|less than a) (second|minute|hour|day|week|month|year)/i
const SECONDS: Record<string, number> = { second: 1, minute: 60, hour: 3600, day: 86_400, week: 604_800, month: 2_592_000, year: 31_536_000 }
function ageOf(says: string): number {
  const m = AGE.exec(says)
  if (!m) return 0
  return (/^\d+$/.test(m[1] ?? '') ? count(m[1] ?? '') : 1) * (SECONDS[(m[2] ?? '').toLowerCase()] ?? 1)
}

export function unitOf(c: Container, all: readonly Container[], restarts = 0): Unit {
  const [group, groupName] = own(GROUPS, c.state) ?? ['other', c.state]
  const isSick = c.says.includes('(unhealthy)')
  return {
    pod: c.name,
    short: shortOf(c, all),
    containers: 1,
    ready: c.state === 'running' && !isSick,
    isStarted: c.state === 'running',
    isRunning: c.state === 'running',
    group: isSick ? 'unhealthy' : group,
    groupName: isSick ? 'Unhealthy' : groupName,
    tone: toneOf(c),
    say: c.says,
    restarts,
    ageS: ageOf(c.says),
    hash: '',
  }
}

export const originOf = (c: Container, all: readonly Container[]): Origin => ({ key: c.id, place: placeText(['local', c.project, c.service, c.name]), pod: c.name, short: shortOf(c, all), container: c.service })

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

export function dockerStatus(place: Place, here: readonly Container[], all: readonly Container[], now: number, restarted: Status['restarted']): Status {
  const units = here.map(c => unitOf(c, all))
  const ready = units.filter(u => u.ready).length
  const bad = units.filter(u => u.tone === Tone.Bad || u.tone === Tone.Warn)
  const one = units.length === 1 ? units[0] : undefined
  const folder = here.find(c => c.folder)?.folder ?? null
  return {
    place: placeText(place.path),
    kind: place.path.length === 2 ? 'project' : 'container',
    say: one ? one.say.replace(/ \(healthy\)$/, '') : bad.length ? `${bad.length} of ${units.length} not up` : `${ready} up`,
    tone: one ? one.tone : bad.some(u => u.tone === Tone.Bad) ? Tone.Bad : bad.length ? Tone.Warn : ready ? Tone.Ok : Tone.Off,
    total: units.length,
    ready,
    version: one ? (here[0]?.image ?? '') : '',
    rollout: null,
    following: null,
    notReady: bad.slice(0, 10).map(u => ({ pod: u.pod, short: u.short, say: u.say })),
    restarted,
    code: folder,
    checkedAt: now,
  }
}

export type Inspected = { status: string; startedAt: string; exit: number; oom: boolean; restarts: number }
const INSPECT = '{{.Id}}|{{.State.Status}}|{{.State.StartedAt}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.RestartCount}}'

export async function inspect(w: Pick<LogWorld, 'run'>, ids: readonly string[]): Promise<Map<string, Inspected>> {
  const out = new Map<string, Inspected>()
  if (!ids.length) return out
  const r = await w.run(['docker', 'inspect', '--type', 'container', '-f', INSPECT, ...ids], { timeout: RUN_MS })
  if (!r.ok && !r.out.trim() && !/no such/i.test(r.err)) throw new LogProblem(`Docker: ${lastLine(r.err) || 'it can’t be reached'}`)
  for (const l of r.out.split('\n').filter(Boolean)) {
    const [id = '', status = '', startedAt = '', exit = '0', oom = '', restarts = '0'] = l.split('|')
    out.set(id, { status, startedAt, exit: count(exit), oom: oom === 'true', restarts: count(restarts) })
  }
  return out
}

export const dockerLogs = (id: string, o: { follow?: boolean; since?: string; tail?: number }): string[] => [
  'docker',
  'logs',
  ...(o.follow ? ['--follow'] : []),
  '--timestamps',
  ...(o.since ? ['--since', o.since] : []),
  '--tail',
  o.tail === undefined ? 'all' : String(o.tail),
  id,
]

export function found(here: readonly Container[], place: Place): readonly Container[] {
  if (here.length) return here
  throw new PlaceError(`Docker has no container at ${sayPath(place.path)}`)
}

export const upCount = (list: readonly Container[]): string => {
  const up = list.filter(c => c.state === 'running').length
  return up ? `${up} up` : plural(list.length, 'container')
}
