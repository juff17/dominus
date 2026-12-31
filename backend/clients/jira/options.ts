import type { FieldSpec, IssueType } from './tracker.ts'
import { FieldKind } from './field-kind.ts'

export function optionFor(types: readonly Pick<IssueType, 'fields'>[], f: FieldSpec, id: string): string {
  if (f.kind !== FieldKind.Choice || f.options.some(o => o.id === id)) return id
  const name = types
    .flatMap(t => t.fields)
    .filter(x => x.id === f.id)
    .flatMap(x => x.options)
    .find(o => o.id === id)?.name
  return f.options.find(o => o.name === name)?.id ?? ''
}

export function fieldDefaults(types: readonly IssueType[], teamId: string, saved: readonly string[]): Record<string, string> {
  const all = types.flatMap(t => t.fields)
  const team = all.find(f => f.kind === FieldKind.Team)
  const known = saved.map(s => s.split('=')).filter(([id, value]) => all.some(f => f.kind === FieldKind.Choice && f.id === id && f.options.some(o => o.id === value)))
  return { ...Object.fromEntries(known), ...(team && teamId ? { [team.id]: teamId } : {}) }
}
