import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { chatRoutes } from './routes.ts'

export const openChatModule = (ctx: Context): Module => joined(chatRoutes(ctx))
