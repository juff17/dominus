const NOT_APPLICABLE: ReadonlySet<unknown> = new Set(['not-a-repo', 'not-set-up'])

export const CallOutcome = { Ok: 'ok', NotApplicable: 'notApplicable', Failed: 'failed' } as const
export type CallOutcome = (typeof CallOutcome)[keyof typeof CallOutcome]
export function outcomeOf(r: { status: number; body: unknown }): CallOutcome {
  if (r.status === 200) return CallOutcome.Ok
  const type = r.body && typeof r.body === 'object' && 'type' in r.body ? r.body.type : null
  return r.status === 422 && NOT_APPLICABLE.has(type) ? CallOutcome.NotApplicable : CallOutcome.Failed
}
