export const ShownKind = { Text: 'text', Long: 'long', Person: 'person', Date: 'date', Datetime: 'datetime', Link: 'link' } as const
export type ShownKind = (typeof ShownKind)[keyof typeof ShownKind]
export type TicketField = { id: string; name: string; kind: ShownKind; value: string }
