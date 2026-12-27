export const LOCAL = 'local'
export const LOOSE = '_other'

export const SourceId = { Docker: 'docker', Kubernetes: 'kubernetes' } as const
export type SourceId = (typeof SourceId)[keyof typeof SourceId]
export type Place = { source: SourceId; path: readonly string[] }

export class PlaceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PlaceError'
  }
}

export const Kind = { Deployment: 'deployment', Statefulset: 'statefulset', Daemonset: 'daemonset', Cronjob: 'cronjob', Job: 'job' } as const
export type Kind = (typeof Kind)[keyof typeof Kind]
const KINDS: readonly string[] = Object.values(Kind)
const isKind = (s: string): s is Kind => KINDS.includes(s)

const LEVEL_NAMES: Record<SourceId, readonly string[]> = {
  docker: ['Where', 'Project', 'Service', 'Container'],
  kubernetes: ['Where', 'Namespace', 'Workload', 'Pod', 'Container'],
}
const SERVICE_DEPTH: Record<SourceId, number> = { docker: 2, kubernetes: 3 }

const CONTEXT = /^[^\s\p{Cc}-][^\s\p{Cc}]{0,252}$/u
const KUBE_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/
const DOCKER_NAME = /^[A-Za-z0-9_][\w.-]{0,127}$/
const MOST = 1000

const encode = (seg: string): string => seg.replace(/[%/\s]/g, c => encodeURIComponent(c))

export const placeText = (path: readonly string[]): string => path.map(encode).join('/')
export const sayPath = (path: readonly string[]): string => path.map(nameOf).join(' / ')
export const nameOf = (seg: string): string => (seg === LOOSE ? 'other containers' : (splitKind(seg)?.name ?? seg))

export function splitKind(seg: string): { kind: Kind; name: string } | null {
  const at = seg.indexOf(':')
  const kind = seg.slice(0, at)
  return at > 0 && isKind(kind) ? { kind, name: seg.slice(at + 1) } : null
}

export const kindSegment = (kind: Kind, name: string): string => (kind === Kind.Deployment ? name : `${kind}:${name}`)

function decode(seg: string): string {
  try {
    return decodeURIComponent(seg)
  } catch {
    throw new PlaceError(`${seg} has a broken % escape`)
  }
}

function checkSegment(source: SourceId, seg: string, depth: number): void {
  if (source === SourceId.Docker) {
    if (!DOCKER_NAME.test(seg)) throw new PlaceError(`${seg} is not a Docker name`)
    return
  }
  const name = depth === 2 ? (splitKind(seg)?.name ?? seg) : seg
  if (!KUBE_NAME.test(name)) throw new PlaceError(`${seg} is not a Kubernetes name`)
}

export function parsePlace(text: string): Place {
  if (text.length > MOST) throw new PlaceError('That place is too long')
  const path = text.split('/').map(s => decode(s.trim()))
  while (path.length > 1 && path.at(-1) === '') path.pop()
  const [where = '', ...rest] = path
  if (!CONTEXT.test(where)) throw new PlaceError(`${where || 'Nothing'} is not a place: start with ${LOCAL} or a kubectl context`)
  const source: SourceId = where === LOCAL ? SourceId.Docker : SourceId.Kubernetes
  if (path.length > LEVEL_NAMES[source].length) throw new PlaceError(`${sayPath(path)} goes deeper than a ${source === SourceId.Docker ? 'container' : 'pod’s container'}`)
  rest.forEach((seg, i) => checkSegment(source, seg, i + 1))
  return { source, path }
}

export const textOf = (p: Place): string => placeText(p.path)
export const envOf = (p: Place): string => p.path[0] ?? LOCAL
export const childOf = (p: Place, seg: string): Place => ({ ...p, path: [...p.path, seg] })
export const levelOf = (p: Place, below = 0): string => LEVEL_NAMES[p.source][p.path.length - 1 + below] ?? ''
export const hasBelow = (p: Place): boolean => p.path.length < LEVEL_NAMES[p.source].length
export const isReadable = (p: Place): boolean => p.path.length >= SERVICE_DEPTH[p.source]
export const serviceOf = (p: Place): Place => ({ ...p, path: p.path.slice(0, Math.max(3, SERVICE_DEPTH[p.source])) })
