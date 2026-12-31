export const FieldKind = { Team: 'team', Choice: 'choice', Text: 'text', Number: 'number', Date: 'date', Datetime: 'datetime', Words: 'words', Person: 'person', Issue: 'issue' } as const
export type FieldKind = (typeof FieldKind)[keyof typeof FieldKind]
