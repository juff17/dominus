export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

export type Model = { id: string; label: string; api: string; filer?: boolean; efforts: readonly Effort[] }

export const MODELS = [
  { id: 'fable', label: 'fable 5.2', api: 'claude-fable-5-2', filer: true, efforts: EFFORTS },
  { id: 'opus', label: 'opus 5.5', api: 'claude-opus-5-5', efforts: EFFORTS },
  { id: 'sonnet', label: 'sonnet 5.5', api: 'claude-sonnet-5-5', filer: true, efforts: EFFORTS },
  { id: 'haiku', label: 'haiku 5.5', api: 'claude-haiku-5-5', filer: true, efforts: EFFORTS },
] as const satisfies readonly Model[]

export type ModelId = (typeof MODELS)[number]['id']

export const MODEL_IDS: ModelId[] = MODELS.map(m => m.id)

export const FILER_MODELS = MODELS.filter((m: Model) => m.filer)
  .reverse()
  .map(m => [m.id, m.label] as const)

export const model = (id: string): Model | undefined => MODELS.find(m => m.id === id)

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
