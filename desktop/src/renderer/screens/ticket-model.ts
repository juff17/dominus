import { ROLE_LABEL, TICKET_ROLE } from './role-model.ts'
export type Role = 'work' | 'review' | 'test'
export type Column = { id: string; name: string; phase: 'todo' | 'doing' | 'done' }
export const ROLE_NAME: Record<Role, string> = { work: ROLE_LABEL[TICKET_ROLE.work], review: ROLE_LABEL[TICKET_ROLE.review], test: ROLE_LABEL[TICKET_ROLE.test] }
