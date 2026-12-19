export const Effort = { Low: 'low', Medium: 'medium', High: 'high', Xhigh: 'xhigh', Max: 'max' } as const
export type Effort = (typeof Effort)[keyof typeof Effort]
export const EFFORTS: readonly Effort[] = Object.values(Effort)

export const ModelId = { Fable: 'fable', Opus: 'opus', Sonnet: 'sonnet', Haiku: 'haiku' } as const
export type ModelId = (typeof ModelId)[keyof typeof ModelId]

export type Model = { id: string; label: string; api: string; filer?: boolean; efforts: readonly Effort[] }

export const MODELS = [
  { id: ModelId.Fable, label: 'fable 5.2', api: 'claude-fable-5-2', filer: true, efforts: EFFORTS },
  { id: ModelId.Opus, label: 'opus 5.5', api: 'claude-opus-5-5', efforts: EFFORTS },
  { id: ModelId.Sonnet, label: 'sonnet 5.5', api: 'claude-sonnet-5-5', filer: true, efforts: EFFORTS },
  { id: ModelId.Haiku, label: 'haiku 5.5', api: 'claude-haiku-5-5', filer: true, efforts: EFFORTS },
] as const satisfies readonly Model[]

export const MODEL_IDS: ModelId[] = MODELS.map(m => m.id)

export const FILER_MODELS = MODELS.filter((m: Model) => m.filer)
  .reverse()
  .map(m => [m.id, m.label] as const)

export const model = (id: string): Model | undefined => MODELS.find(m => m.id === id)

export function modelName(api: string): string {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(api) ?? []
  if (!family || !major) return api
  return `${family[0]?.toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`
}

export const effortsOf = (id: string): readonly Effort[] => model(id)?.efforts ?? EFFORTS

export function modelEfforts(offered: readonly string[], id: string): readonly string[] {
  const can: readonly string[] = effortsOf(id)
  const kept = offered.filter(e => e === 'default' || can.includes(e))
  return kept.length ? kept : offered
}

export function fitEffort(id: string, effort: string): string {
  const want = EFFORTS.indexOf(effort as Effort)
  const can = effortsOf(id)
  if (want < 0 || can.includes(effort as Effort)) return effort
  return [...can].reverse().find(e => EFFORTS.indexOf(e) < want) ?? can[0] ?? effort
}

const SMALL_CONTEXT = [/^claude-[0-3]-/, /^claude-instant/, /^claude-haiku-4-5/, /^claude-(sonnet|opus)-4-[015]\b/, /^claude-(sonnet|opus)-4(-\d{8})?$/]

export function contextWindow(api: string): number {
  if (/\[1m\]$/i.test(api)) return 1_000_000
  return SMALL_CONTEXT.some(re => re.test(api)) ? 200_000 : 1_000_000
}
