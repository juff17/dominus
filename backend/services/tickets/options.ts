import type { FieldSpec, IssueType } from './tracker.ts'

export function optionFor(types: readonly Pick<IssueType, 'fields'>[], f: FieldSpec, id: string): string {
  if ((f.kind !== 'choice' && f.kind !== 'ownTeam') || f.options.some(o => o.id === id)) return id
  const name = types
    .flatMap(t => t.fields)
    .filter(x => x.id === f.id)
    .flatMap(x => x.options)
    .find(o => o.id === id)?.name
  return f.options.find(o => o.name === name)?.id ?? ''
}
