export const PipeFrom = { Mine: 'mine', Review: 'review', Started: 'started', Watched: 'watched', Branches: 'branches' } as const
export type PipeFrom = (typeof PipeFrom)[keyof typeof PipeFrom]
export const PIPE_FROM: readonly PipeFrom[] = Object.values(PipeFrom)
export const PIPE_FROM_DEFAULT: readonly PipeFrom[] = [PipeFrom.Mine, PipeFrom.Review, PipeFrom.Started]
export const pipeFrom = (v: unknown): PipeFrom[] => (Array.isArray(v) ? PIPE_FROM.filter(f => v.includes(f)) : [])
