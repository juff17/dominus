import type { Server } from 'node:http'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { sessionBrowsers } from './routes.ts'

const SWEEP_MS = 60_000

export type BrowserModule = Module & { isAttached: () => boolean; start: (listen: (server: Server, path: string) => Promise<void>) => void; close: () => void }

export function openBrowserModule(ctx: Context): BrowserModule {
  const { hub, routes, start, close } = sessionBrowsers(ctx)
  return { ...joined({ routes, jobs: [{ name: 'sweep browsers', everyMs: SWEEP_MS, run: hub.sweep }] }), isAttached: hub.isAttached, start, close }
}
