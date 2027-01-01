import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { type LogsNeeds, openLogs } from './open.ts'
import { logRoutes } from './routes.ts'
import { watcherRoutes } from './watcher-routes.ts'

export type LogsModule = Module & { noteDismissed: (id: string) => void; isResuming: () => boolean }

export function openLogsModule(ctx: Context, needs: LogsNeeds): LogsModule {
  const { logs, ...own } = openLogs(ctx, needs)
  return { ...joined(own, logRoutes(ctx, logs), watcherRoutes(ctx, logs)), noteDismissed: logs.reports.dismissed, isResuming: logs.watchers.isResuming }
}
