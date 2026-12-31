import type { Api } from '../server/endpoint.ts'
import { CHAT_API } from '../services/chat/api.ts'
import { TODO_API } from '../services/workspace/todos/api.ts'

export const APIS: readonly Api[] = [CHAT_API, TODO_API]
