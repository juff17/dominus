import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BOUND_ROUTES, BOUND_SCOPES, UNWATCHED_ROUTE } from '../../backend/daemon/auth.ts'
import { SPEC_FILE, operations } from '../e2e/openapi.mjs'
import { world } from '../e2e/world.mjs'
import { withLogs } from '../fixtures/logs/box.mjs'

const HERE = import.meta.dirname
const SCHEMATHESIS = join(HERE, '.venv/bin/schemathesis')
const STUBS = ['ssh', 'curl', 'wget', 'secret-tool', 'xdg-open', 'xdg-mime', 'notify-send', 'gdbus', 'hyprctl', 'swaymsg', 'wmctrl', 'konsole', 'systemctl', 'code']
const EXAMPLES = 40
const SLOW_SECONDS = 20
const CHECKS = ['not_a_server_error', 'status_code_conformance', 'content_type_conformance', 'response_schema_conformance', 'negative_data_rejection', 'no_token_in_answer', 'scope_is_kept', 'stranger_is_refused', 'good_token_is_known', 'good_caller_is_known']

export const TOKENS = ['mcp', 'stranger', 'none', 'user']

/**
 * @typedef {{ user: string, mcp: string }} Secrets
 * @typedef {[label: string, status: number, request?: number]} Sent
 * @typedef {{ dir: string, socket: string, secrets: Secrets, caller: string, places: string[], token: string, seed: number, examples?: number, spec?: string, only?: string[], seconds?: number, phases?: string }} Sweep
 */

export function missing() {
  const pinned = /schemathesis==([\d.]+)/.exec(readFileSync(join(HERE, 'pyproject.toml'), 'utf8'))?.[1]
  const python = join(HERE, '.venv/lib')
  const has = existsSync(SCHEMATHESIS) && readdirSync(python).some(v => existsSync(join(python, v, 'site-packages', `schemathesis-${pinned}.dist-info`)))
  return has ? '' : `Schemathesis ${pinned} is not installed: run npm run setup:fuzz (needs uv, https://docs.astral.sh/uv)`
}

/** @param {Sweep} o */
export function sweep({ dir, socket, secrets, caller, places, token, seed, examples = EXAMPLES, spec = SPEC_FILE, only = [], seconds = SLOW_SECONDS, phases }) {
  mkdirSync(dir, { recursive: true })
  const plan = join(dir, 'plan.json')
  const sentFile = join(dir, 'sent.jsonl')
  writeFileSync(sentFile, '')
  writeFileSync(
    plan,
    JSON.stringify({
      socket,
      token,
      seed,
      places,
      bearer: { mcp: secrets.mcp, stranger: secrets.mcp, user: secrets.user }[token] ?? null,
      caller: token === 'mcp' || token === 'stranger' ? caller : null,
      secrets: Object.values(secrets),
      sent: sentFile,
      boundRoutes: [...BOUND_ROUTES],
      boundScopes: BOUND_SCOPES,
      unwatchedRoute: UNWATCHED_ROUTE,
    }),
    { mode: 0o600 },
  )
  const args = ['--config-file', join(HERE, 'schemathesis.toml'), 'run', spec, `--seed=${seed}`, `--max-examples=${examples}`, `--checks=${CHECKS.join(',')}`, ...(phases ? [`--phases=${phases}`] : []), `--request-timeout=${seconds}`, ...only.map(id => `--include-operation-id=${id}`)]
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, FUZZ_PLAN: plan, SCHEMATHESIS_HOOKS: join(HERE, 'hooks.py'), PYTHONDONTWRITEBYTECODE: '1', PYTHONHASHSEED: '0', NO_COLOR: '1' }
  const child = spawn(SCHEMATHESIS, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  for (const from of [child.stdout, child.stderr])
    from.setEncoding('utf8').on('data', text => {
      output += text
    })
  return /** @type {Promise<{ isOk: boolean, output: string, sent: Sent[] }>} */ (
    new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', code => {
        const sent = readFileSync(sentFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
        resolve({ isOk: code === 0, output, sent })
      })
    })
  )
}

export function hiddenErrors(dir) {
  if (!existsSync(dir)) return ['dominusd wrote no log']
  const lines = readdirSync(dir).flatMap(f => readFileSync(join(dir, f), 'utf8').split('\n'))
  return lines.filter(l => / (ERROR dominusd: (action failed|request failed|crashed)|(ERROR|WARN) dominusd: snapshot failed) /.test(l) || (/ (ERROR|WARN) /.test(l) && /\b(TypeError|RangeError|ReferenceError)\b/.test(l)))
}

export const offlineEnv = (root, port) => ({
  NODE_OPTIONS: `--import=${pathToFileURL(join(HERE, 'offline.mjs')).href}`,
  FUZZ_ONLY_PORT: String(port),
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CEILING_DIRECTORIES: root,
})

async function open() {
  const w = await world({ pushesTo: 'github.com/jl/gad' })
  withLogs(w)
  for (const name of STUBS) writeFileSync(join(w.bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const home = join(w.root, 'dominus-home')
  mkdirSync(home, { recursive: true })
  Object.assign(w.env, offlineEnv(w.root, new URL(w.env.JIRA_SITE).port), { DOMINUS_HOME: home })
  try {
    const d = await w.dominusd()
    const token = name => readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', name), 'utf8').trim()
    return { w, d, secrets: { user: token('api.token'), mcp: token('mcp.token') } }
  } catch (err) {
    await w.close()
    throw err
  }
}

/** @param {{ token: string, isOk: boolean, sent: Sent[], asked: string[], died?: string, logged?: string[] }} o */
export function problemsOf({ token, isOk, sent, asked, died = '', logged = [] }) {
  const answered = new Set(sent.map(([label]) => label))
  const never = asked.filter(x => !answered.has(x))
  return [
    ...(isOk ? [] : ['Schemathesis failed']),
    ...(died ? [`dominusd exited ${died}`] : []),
    ...logged.map(l => `dominusd logged: ${l.slice(0, 1000)}`),
    ...(never.length ? [`${never.length} operations never answered, such as ${never.slice(0, 5).join(', ')}`] : []),
    ...(['mcp', 'user'].includes(token) && !reachedBy(sent).length ? ['nothing answered 2xx'] : []),
  ].map(why => `${token}: ${why}`)
}

const reachedBy = sent => [...new Set(sent.filter(([, status]) => status < 300).map(([label]) => label))]
const nameOf = o => `${o.method} ${o.path}`

const placesOf = w => [join(w.root, 'projects', 'gad'), join(w.root, 'projects', 'api'), join(w.root, 'no-such-folder'), join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'api.token')]

async function sweepWorld({ token, seed, examples, phases }) {
  const asked = token === 'stranger' ? operations.filter(o => BOUND_ROUTES.has(nameOf(o))) : operations
  const { w, d, secrets } = await open()
  try {
    const only = asked.length < operations.length ? asked.map(o => o.op.operationId) : []
    const { isOk, output, sent } = await sweep({ dir: join(w.root, 'fuzz'), socket: w.sock, secrets, caller: String(w.monPid), places: placesOf(w), token, seed, examples, phases, only })
    const { exitCode, signalCode } = d.child
    const died = exitCode === null && signalCode === null ? '' : `${exitCode ?? signalCode}: ${d.stderr().slice(-2000)}`
    const logged = hiddenErrors(join(w.box.env.XDG_STATE_HOME, 'agent-hub', 'logs'))
    return { token, output, sent, reached: reachedBy(sent), problems: problemsOf({ token, isOk, sent, asked: asked.map(nameOf), died, logged }) }
  } finally {
    await w.close()
  }
}

/** @param {{ seed: number, examples?: number, phases?: string }} o */
export async function round({ seed, examples, phases }) {
  const settled = await Promise.allSettled(TOKENS.map(token => sweepWorld({ token, seed, examples, phases })))
  return settled.map(s => {
    if (s.status === 'rejected') throw s.reason
    return s.value
  })
}

function numberArg(name) {
  const text = process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1]
  if (text !== undefined && !/^[1-9]\d*$/.test(text)) {
    console.error(`--${name} is a whole number from 1, not ${JSON.stringify(text)}`)
    process.exit(2)
  }
  return text === undefined ? undefined : Number(text)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const first = (numberArg('seed') ?? Date.now()) % 1e9
  const until = performance.now() + (numberArg('seconds') ?? 0) * 1000
  const examples = numberArg('examples')
  const why = missing()
  if (why) {
    console.error(why)
    process.exit(2)
  }
  let seed = first
  let failed = 0
  do {
    const sweeps = await round({ seed, examples })
    const bad = sweeps.filter(s => s.problems.length)
    for (const s of bad) console.log(`${s.output}\n${s.problems.join('\n')}\n`)
    console.log(`seed ${seed}: ${sweeps.map(s => `${s.token} ${s.sent.length} requests, ${s.reached.length} operations answered 2xx`).join('; ')}`)
    if (bad.length) {
      failed++
      console.log(`To see this again: npm run fuzz:api -- --seed=${seed}${examples ? ` --examples=${examples}` : ''}\n`)
    }
    seed++
  } while (performance.now() < until)
  console.log(`${failed} of ${seed - first} rounds failed`)
  process.exit(failed ? 1 : 0)
}
