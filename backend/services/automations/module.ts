import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { automationRoutes } from './routes.ts'
import type { Sources } from './rules.ts'

export const openAutomationsModule = (ctx: Context, src: Sources): Module => joined(automationRoutes(ctx, src))
