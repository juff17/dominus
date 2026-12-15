const NOT_APPLICABLE: ReadonlySet<unknown> = new Set(['not-a-repo'])

export function outcomeOf(r: { status: number; body: unknown }): 'ok' | 'notApplicable' | 'failed' {
  if (r.status === 200) return 'ok'
  const type = r.body && typeof r.body === 'object' && 'type' in r.body ? r.body.type : null
  return r.status === 422 && NOT_APPLICABLE.has(type) ? 'notApplicable' : 'failed'
}
