import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { decide } from '../plugins/dominus/lib/ts/approval-guard.ts'

type Box = { root: string; home: string; runtime: string; state: string; config: string; env: Record<string, string>; cleanup(): void }
export const { sandbox }: { sandbox(name: string): Box } = await import(new URL('./harness.mjs', import.meta.url).href)

export type Env = Record<string, string>
export type Input = Record<string, unknown>
export type Decision = 'allow' | 'deny'

export const PLUGIN = fileURLToPath(new URL('../plugins/dominus/', import.meta.url))

export const payloadOf = (command: string, tool = 'Bash', toolInput?: Input, cwd?: string): string =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput ?? { command }, ...(cwd ? { cwd } : {}) })

export function within<T>(env: Env, work: () => T): T {
  const before = { ...process.env }
  const folder = process.cwd()
  const swap = (to: NodeJS.ProcessEnv): void => {
    for (const name of Object.keys(process.env)) delete process.env[name]
    Object.assign(process.env, to)
  }
  try {
    swap(env)
    process.chdir(PLUGIN)
    return work()
  } finally {
    process.chdir(folder)
    swap(before)
  }
}

export const reasonIn = (env: Env, input: string): string | null => within(env, () => decide(input))
export const decideIn = (env: Env, input: string): Decision => (reasonIn(env, input) === null ? 'allow' : 'deny')

export type Guard = {
  box: Box
  env: Env
  run: string
  state: string
  hook(command: string, tool?: string, toolInput?: Input): Decision
  log(): string
}

export function guard(t: TestContext, extra: Env = {}, cwd?: string): Guard {
  const box = sandbox('approval-guard')
  t.after(() => box.cleanup())
  const env: Env = { ...box.env, AGENT_HUB_LOG_DIR: join(box.root, 'logs'), ...extra }
  return {
    box,
    env,
    run: env.XDG_RUNTIME_DIR ?? '',
    state: env.XDG_STATE_HOME ?? '',
    hook: (command, tool, toolInput) => decideIn(env, payloadOf(command, tool, toolInput, cwd)),
    log: () => readFileSync(join(box.root, 'logs', 'approval_guard.log'), 'utf8'),
  }
}
