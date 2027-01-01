import type { History } from '../../agents/history.ts'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { diagramRoutes, openDiagrams } from './diagrams/routes.ts'
import { dictationRoutes } from './dictation/routes.ts'
import { hubRoutes } from './hub/routes.ts'
import { imageRoutes, sweepPasted } from './images.ts'
import { noteRoutes } from './notes-routes.ts'
import { todoRoutes } from './todos/routes.ts'

type Needs = { past: Pick<History, 'find' | 'version'>; noteDismissed: (id: string) => void }
export type Workspace = Module & { syncDiagrams: () => void; sweepImages: () => void; isInstalling: () => boolean }

export function openWorkspaceModule(ctx: Context, { past, noteDismissed }: Needs): Workspace {
  const diagrams = openDiagrams(ctx, past)
  const dictation = dictationRoutes(ctx)
  return {
    ...joined(todoRoutes(ctx), hubRoutes(ctx), imageRoutes(ctx), dictation, diagramRoutes(ctx, diagrams), noteRoutes(ctx, noteDismissed)),
    syncDiagrams: diagrams.sync,
    sweepImages: () => sweepPasted(),
    isInstalling: dictation.isInstalling,
  }
}
