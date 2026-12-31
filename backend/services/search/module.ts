import type { History } from '../../agents/history.ts'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { searchRoutes } from './routes.ts'

export const openSearchModule = (ctx: Context, past: History): Module => joined(searchRoutes(ctx, past))
