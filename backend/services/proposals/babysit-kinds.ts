export const RebaseKind = { Clean: 'clean', Conflict: 'conflict' } as const
export type RebaseKind = (typeof RebaseKind)[keyof typeof RebaseKind]
export const JobKind = { Retry: 'retry', Manual: 'manual', Deploy: 'deploy' } as const
export type JobKind = (typeof JobKind)[keyof typeof JobKind]
export const JOB_KINDS: readonly JobKind[] = Object.values(JobKind)
