// The Claude models every picker offers: New agent, Settings, the todo
// hand-off and the todo filer. Adding one here adds it everywhere.
//   id     what `claude --model` takes and Settings stores
//   api    the full model id, for the filer's `claude --model`
//   filer  whether the todo filer may use it (it writes one short item)
//   efforts  the `claude --effort` levels the model takes, lowest first
// The order is the pickers', most capable first.

// Every effort level some model takes, lowest first. A model's own list is
// a subset of it, in the same order.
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

// Smallest first, as [id, label] for a Settings choice.
export const FILER_MODELS = MODELS.filter((m: Model) => m.filer)
  .reverse()
  .map(m => [m.id, m.label] as const)

export const model = (id: string): Model | undefined => MODELS.find(m => m.id === id)

// The levels a picker offers beside a model. Claude's default model, or one
// this list doesn't know, gets every level, since which it is isn't known
// here and claude itself says if one doesn't fit.
export const effortsOf = (id: string): readonly Effort[] => model(id)?.efforts ?? EFFORTS

// Of a picker's levels, those `id` takes; all of them if it takes none.
export function modelEfforts(offered: readonly string[], id: string): readonly string[] {
  const can: readonly string[] = effortsOf(id)
  const kept = offered.filter(e => e === 'default' || can.includes(e))
  return kept.length ? kept : offered
}

// The effort an agent runs `id` with: the wanted level when the model takes
// it, else the highest it takes below that, else its lowest. 'default' and
// anything that isn't a level are left as they are.
export function fitEffort(id: string, effort: string): string {
  const want = EFFORTS.indexOf(effort as Effort)
  const can = effortsOf(id)
  if (want < 0 || can.includes(effort as Effort)) return effort
  return [...can].reverse().find(e => EFFORTS.indexOf(e) < want) ?? can[0] ?? effort
}

export const modelLabel = (id: string): string => model(id)?.label ?? id

// "Haiku", for a sentence.
export const modelName = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1)

export const LONGEST_MODEL_ID: ModelId = MODEL_IDS.reduce((a, b) => (b.length > a.length ? b : a))

// How many tokens of context a model reads, by its API id. Every model since
// Opus 4.6 and Sonnet 4.6 reads 1M, and so does an id this list doesn't know,
// since new models keep the 1M window. An id Claude Code ran with its 1M
// option ends in [1m].
const SMALL_CONTEXT = [/^claude-[0-3]-/, /^claude-instant/, /^claude-haiku-4-5/, /^claude-(sonnet|opus)-4-[015]\b/, /^claude-(sonnet|opus)-4(-\d{8})?$/]

export function contextWindow(api: string): number {
  if (/\[1m\]$/i.test(api)) return 1_000_000
  return SMALL_CONTEXT.some(re => re.test(api)) ? 200_000 : 1_000_000
}
