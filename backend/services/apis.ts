import type { Api } from '../server/endpoint.ts'
import { TODO_API } from './todos/api.ts'

export const APIS: readonly Api[] = [TODO_API]
