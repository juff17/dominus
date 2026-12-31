import { CHAT_API } from './chat/api.ts'
import type { Api } from './endpoint.ts'
import { TODO_API } from './todos/api.ts'

export const APIS: readonly Api[] = [CHAT_API, TODO_API]
