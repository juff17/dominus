import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { type SessionBrowsers, sessionBrowsers } from './routes.ts'

const SWEEP_MS = 60_000

export type BrowserModule = Module & { isAttached: () => boolean; start: SessionBrowsers['start']; close: () => void }

export function openBrowserModule(ctx: Context): BrowserModule {
  const { hub, routes, start, close } = sessionBrowsers(ctx)
  return { ...joined({ routes, jobs: [{ name: 'sweep browsers', everyMs: SWEEP_MS, run: hub.sweep }] }), isAttached: hub.isAttached, start, close }
}
