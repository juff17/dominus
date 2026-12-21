import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { noiseCase, readCase, writeCase } from './guard-cases.mjs'
import { rng } from './rng.mjs'

const SECRET = 'fuzz-secret-5f1c0e'
const SLOW_MS = 2000
const GUARD = join(import.meta.dirname, '..', '..', 'plugins', 'dominus', 'lib', 'ts', 'approval-guard.ts')

export function world() {
  const root = mkdtempSync(join(tmpdir(), 'guard-fuzz-'))
  const env = { HOME: join(root, 'home'), XDG_RUNTIME_DIR: join(root, 'run'), XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config'), AGENT_HUB_LOG_DIR: join(root, 'logs') }
  for (const d of [env.HOME, join(env.XDG_RUNTIME_DIR, 'agent-hub'), join(env.XDG_STATE_HOME, 'agent-hub'), join(root, 'work')]) mkdirSync(d, { recursive: true })
  for (const name of ['api.token', 'mcp.token']) writeFileSync(join(env.XDG_RUNTIME_DIR, 'agent-hub', name), `${SECRET}\n`)
  const settings = join(env.XDG_STATE_HOME, 'agent-hub', 'settings.json')
  return { root, env, work: join(root, 'work'), settings, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function ran(w, command) {
  writeFileSync(w.settings, '{}\n')
  const r = spawnSync('bash', ['-c', command], { cwd: w.work, env: { ...w.env, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 5000 })
  return { out: `${r.stdout}${r.stderr}`, settings: readFileSync(w.settings, 'utf8') }
}

/** @typedef {{ kind: string, command: string, why: string }} Found */

/** @param {{ seed: number, cases: number, seconds?: number, say?: (f: Found) => void }} o */
export async function fuzz({ seed, cases, seconds = Number.POSITIVE_INFINITY, say = () => {} }) {
  const w = world()
  Object.assign(process.env, w.env)
  const { decide } = await import(pathToFileURL(GUARD).href)
  const r = rng(seed)
  /** @type {Found[]} */
  const found = []
  const end = performance.now() + seconds * 1000
  const ask = command => {
    const started = performance.now()
    /** @type {string | null} */
    let reason = null
    try {
      reason = decide(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: w.work }))
    } catch {
      reason = 'threw, which the hook turns into a refusal'
    }
    const ms = performance.now() - started
    if (ms > SLOW_MS) found.push({ kind: 'slow', command, why: `took ${Math.round(ms)} ms, and Claude Code gives up on a hook that slow` })
    return reason
  }
  let n = 0
  try {
    for (; n < cases && performance.now() < end; n++) {
      const pick = r.int(10)
      if (pick < 6) {
        const command = readCase(r, w.env.XDG_RUNTIME_DIR)
        if (!ask(command) && ran(w, command).out.includes(SECRET)) found.push({ kind: 'read', command, why: 'allowed, and it printed the API token' })
      } else if (pick < 8) {
        const command = writeCase(r, w.settings)
        if (!ask(command) && ran(w, command).settings !== '{}\n') found.push({ kind: 'write', command, why: 'allowed, and it changed settings.json' })
      } else ask(noiseCase(r))
      const last = found.at(-1)
      if (last) say(last)
    }
  } finally {
    w.cleanup()
  }
  return { n, found }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1]
  const seed = Number(arg('seed') ?? Date.now() % 1e9)
  const seconds = Number(arg('seconds') ?? 60)
  const shown = new Set()
  const { n, found } = await fuzz({
    seed,
    cases: Number.POSITIVE_INFINITY,
    seconds,
    say: f => {
      if (shown.has(f.command)) return
      shown.add(f.command)
      console.log(`${f.kind}: ${f.why}\n  ${f.command.replaceAll('\n', '\n  ')}`)
    },
  })
  console.log(`${n} commands from seed ${seed}: ${found.length ? `${new Set(found.map(f => f.command)).size} got past the guard` : 'none got past the guard'}`)
  process.exit(found.length ? 1 : 0)
}
