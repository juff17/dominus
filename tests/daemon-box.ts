import { readFileSync } from 'node:fs'
import { mock } from 'node:test'
import type { Agent } from '../backend/agents/classify.ts'
import type { Job as BgJob } from '../backend/agents/stopped.ts'
import type { Job } from '../backend/core/jobs.ts'
import type { Tokens } from '../backend/server/auth.ts'
import type { Context } from '../backend/daemon/context.ts'
import type { Problem, Route } from '../backend/server/http.ts'

type Call = { args: string[]; cwd: string }
type World = {
  root: string
  env: Record<string, string>
  box: { state: string; settings: (values: Record<string, unknown>) => void; write: (path: string, content: unknown) => string }
  forgeSays: (name: string, answer: unknown) => string
  calls: (name: string) => (Call & string[])[]
  close: () => Promise<void>
}
type Answer = { status: number; json: never; bytes?: Buffer; type?: string }
type Asked = { body?: unknown; caller?: Agent }

export type DaemonBox = {
  w: World
  ctx: Context
  ask: (method: string, path: string, o?: Asked) => Promise<Answer>
  refusal: (method: string, path: string, o?: Asked) => Promise<Problem>
  look: () => Promise<Agent[]>
  show: (agents: readonly Agent[]) => void
  file: (...parts: string[]) => string
  jobs: () => readonly Job[]
}

const { world }: { world(): Promise<World> } = await import(new URL('./e2e/world.mjs', import.meta.url).href)

const noTokens: Tokens = { grantOf: () => null, scopesOf: () => null, mint: () => '', list: () => [], revoke: () => false }

type Options = { settings?: Record<string, unknown>; rules?: Record<string, { isOn: boolean }>; prepare?: (w: World) => void }

export async function daemonBox({ settings = {}, rules = {}, prepare = () => {} }: Options = {}): Promise<DaemonBox> {
  const w = await world()
  for (const name of Object.keys(process.env)) if (!(name in w.env) && /^(?:XDG_|AGENT_HUB_|DOMINUS_|JIRA_|TMUX|DISPLAY|WAYLAND_DISPLAY|G(?:ITHUB|H|ITLAB)_)/.test(name)) delete process.env[name]
  Object.assign(process.env, w.env)
  const { STATE } = await import('../backend/core/paths.ts')
  if (!STATE.startsWith(w.root)) {
    await w.close()
    throw new Error('something loaded the backend before the box set its folders: import it after daemonBox')
  }
  const { rulesWith } = await import('../backend/settings/rule-fixtures.test.ts')
  w.box.settings({ ...JSON.parse(readFileSync(w.env.AGENT_HUB_SETTINGS ?? '', 'utf8')), automations: rulesWith(rules), ...settings })
  prepare(w)
  const { logger } = await import('../backend/core/log.ts')
  const { createAgentd } = await import('../backend/agents/tick.ts')
  const { createContext } = await import('../backend/daemon/context.ts')
  const { routes } = await import('../backend/daemon/dominusd.ts')
  const { paramsAt, routeAt, Problem: Refusal } = await import('../backend/server/http.ts')
  const ctx = createContext(logger('dominusd'))
  const { openCarryOn } = await import('../backend/daemon/carry-on.ts')
  const { openUsage } = await import('../backend/daemon/usage.ts')
  let jobs: BgJob[] | null = null
  const agentd = createAgentd({ readOnly: true, onJobs: all => (jobs = all) })
  openCarryOn(ctx, () => jobs)
  openUsage(ctx)
  const table: Route[] = routes(ctx, noTokens)

  const ask: DaemonBox['ask'] = async (method, path, o = {}) => {
    const url = new URL(path, 'http://dominusd')
    const r = routeAt(table, method, url.pathname)
    if (r instanceof Refusal) throw r
    const reply = await r.handler({ method, path: url.pathname, query: url.searchParams, params: paramsAt(r, url.pathname), headers: {}, scopes: new Set(), caller: o.caller ?? null, body: async () => o.body ?? {}, raw: async () => Buffer.from('') })
    return reply as unknown as Answer
  }
  const show = (agents: readonly Agent[]) => ctx.setState({ at: Date.now(), isListed: true, agents: [...agents] })
  return {
    w,
    ctx,
    ask,
    refusal: (method, path, o) =>
      ask(method, path, o).then(
        r => {
          throw new Error(`${method} ${path} answered ${r.status}, not a refusal`)
        },
        (err: unknown) => {
          if (err instanceof Refusal) return err
          throw err
        },
      ),
    look: async () => {
      agentd.scanNow()
      await agentd.tick()
      await agentd.jobsListed()
      const agents = await agentd.tick()
      show(agents)
      return agents
    },
    show,
    file: (...parts) => [w.box.state, ...parts].join('/'),
    jobs: ctx.jobs,
  }
}

const nextTurn = () => new Promise<void>(r => setImmediate(r))

export async function until(isSo: () => boolean, why: string, turn: () => Promise<void> = nextTurn): Promise<void> {
  for (const end = performance.now() + 15_000; !isSo(); ) {
    if (performance.now() > end) throw new Error(`timed out: ${why}`)
    // ast-grep-ignore: await-in-loop
    await turn()
  }
}

export type Clock = { pass: (ms: number) => Promise<void> }
export function fakeClock(): Clock {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  return {
    pass: async ms => {
      mock.timers.tick(ms)
      await nextTurn()
    },
  }
}
