import type { HostResult } from '../../clients/forge/prs.ts'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { environmentRoutes, sweepTestRuns } from './environment-routes.ts'
import { loginRoutes, openLogins } from './login-routes.ts'
import { settingsRoutes } from './routes.ts'

export const openSettingsModule = (ctx: Context, hosts: () => readonly HostResult[]): Module => joined(settingsRoutes(ctx), environmentRoutes(ctx), sweepTestRuns(ctx), loginRoutes(ctx, openLogins(ctx), hosts))
