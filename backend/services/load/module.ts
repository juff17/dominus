import { existsSync, rmSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { agentClients } from '../../agents/clients.ts'
import { file } from '../../core/contract.ts'
import { writeAtomic } from '../../core/json.ts'
import { logger } from '../../core/log.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'
import type { Context } from '../../server/context.ts'
import type { Module } from '../../server/module.ts'
import { serving } from '../../server/serve.ts'
import { load as settings } from '../../settings/settings.ts'
import { dropNote, writeNote } from '../workspace/public.ts'
import { LOAD_API } from './api.ts'
import { createBalancer } from './balancer.ts'
import { cgroups, freeMemory } from './groups.ts'

const EVERY_MS = 500
const ADOPT_MS = 3000
const serve = serving(LOAD_API)
const log = logger('load')

const mark = (path: string, isSo: boolean): void => (isSo ? writeAtomic(path, '') : rmSync(path, { force: true }))

export type LoadModule = Module & { letGo: () => void }

export function openLoadModule(ctx: Context): LoadModule {
  const { run, host } = agentClients(ctx.log)
  const world = { cores: availableParallelism(), memory: totalmem() }
  const costs = file('loadCosts')
  const busy = file('loadBusy')
  const on = file('loadOn')
  let note = ''
  const balancer = createBalancer({
    ...world,
    groups: cgroups({ ...world, run, log }),
    freeMemory: () => freeMemory(),
    isOn: () => settings()['hub.limitLoad'],
    agentPids: async () => [...(await host.panes()).values()].filter(p => !p.dead && p.pid > 1).map(p => p.pid),
    kept: () => readStateFile({ file: costs, parse: v => v, log }),
    keep: book => writeStateFile(costs, book),
    markBusy: isBusy => mark(busy, isBusy),
    isLeftOn: () => existsSync(on),
    markOn: isOn => mark(on, isOn),
    tell: problem => {
      if (note) dropNote(note)
      note = problem ? writeNote(t(`load.${problem}.title`), t(`load.${problem}.message`), { session: '', pane: '', pid: process.pid }, { isKept: true }).file : ''
    },
    log,
    now: Date.now,
  })
  return {
    routes: [serve('POST /v1/load/turns', ({ body, answer }) => answer(200, { mayStart: balancer.turn(body) }))],
    jobs: [{ name: 'balance load', everyMs: EVERY_MS, run: balancer.tick }, { name: 'limit agents', everyMs: ADOPT_MS, run: balancer.adopt }],
    resources: [],
    on: [],
    letGo: balancer.close,
  }
}
