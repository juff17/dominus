export type Role = 'work' | 'review' | 'test'
export type Rule = { column: string; role: Role; isFix: boolean; isOn: boolean }
export type Column = { id: string; name: string; phase: 'todo' | 'doing' | 'done' }
export const ROLE_NAME: Record<Role, string> = { work: 'Worker', review: 'Reviewer', test: 'Tester' }
