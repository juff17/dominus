import { ROLE_LABEL, TICKET_ROLE } from './role-model.ts'
export const Role = { Work: 'work', Review: 'review', Test: 'test' } as const
export type Role = (typeof Role)[keyof typeof Role]
export const Phase = { Todo: 'todo', Doing: 'doing', Done: 'done' } as const
export type Phase = (typeof Phase)[keyof typeof Phase]
export type Column = { id: string; name: string; phase: Phase }
export const ROLE_NAME: Record<Role, string> = { work: ROLE_LABEL[TICKET_ROLE.work], review: ROLE_LABEL[TICKET_ROLE.review], test: ROLE_LABEL[TICKET_ROLE.test] }
