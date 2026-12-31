import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BOUND_ROUTES, BOUND_SCOPES, UNWATCHED_ROUTE } from '../../backend/server/auth.ts'
import { SPEC_FILE, operations } from '../e2e/openapi.mjs'
import { world } from '../e2e/world.mjs'
import { withLogs } from '../fixtures/logs/box.mjs'
import { STUBS, offlineEnv } from './box.mjs'
import { GITLAB_HOST, REPO_NAME, STORE } from '../fixtures/names.ts'

const HERE = import.meta.dirname
const SCHEMATHESIS = join(HERE, '.venv/bin/schemathesis')
const EXAMPLES = 40
const SLOW_SECONDS = 20
const CHECKS = ['not_a_server_error', 'status_code_conformance', 'content_type_conformance', 'response_schema_conformance', 'negative_data_rejection', 'no_token_in_answer', 'scope_is_kept', 'stranger_is_refused', 'good_token_is_known', 'good_caller_is_known']

export const TOKENS = ['mcp', 'stranger', 'none', 'user']

/**
 * @typedef {{ user: string, mcp: string }} Secrets
 * @typedef {[label: string, status: number, request?: number]} Sent
 * @typedef {{ dir: string, socket: string, secrets: Secrets, caller: string, places: string[], values?: Record<string, string[]>, settings?: Record<string, unknown>, token: string, seed: number, examples?: number, spec?: string, only?: string[], seconds?: number, phases?: string }} Sweep
 */

export function missing() {
  const pinned = /schemathesis==([\d.]+)/.exec(readFileSync(join(HERE, 'pyproject.toml'), 'utf8'))?.[1]
  const python = join(HERE, '.venv/lib')
  const has = existsSync(SCHEMATHESIS) && readdirSync(python).some(v => existsSync(join(python, v, 'site-packages', `schemathesis-${pinned}.dist-info`)))
  return has ? '' : `Schemathesis ${pinned} is not installed: run npm run setup:fuzz (needs uv, https://docs.astral.sh/uv)`
}

/** @param {Sweep} o */
export function sweep({ dir, socket, secrets, caller, places, values = {}, settings = {}, token, seed, examples = EXAMPLES, spec = SPEC_FILE, only = [], seconds = SLOW_SECONDS, phases }) {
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
      values,
      settings,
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

/** @param {Awaited<ReturnType<typeof world>>} w */
function addData(w) {
  const state = join(w.box.env.XDG_STATE_HOME, 'dominus')
  const approvals = join(state, 'approvals')
  const read = id => JSON.parse(readFileSync(join(approvals, `${id}.json`), 'utf8'))
  for (const name of ['api', 'web']) for (const file of ['login.js', 'old.js']) writeFileSync(join(w.root, 'projects', name, file), 'export const x = 1\n')
  const panes = join(w.box.env.XDG_CACHE_HOME, 'claude-diagram-pane', 'panes')
  const drawn = JSON.parse(readFileSync(join(panes, 'job-job-done.json'), 'utf8')).diagrams[0]
  for (const job of ['done', 'work', 'perm', 'mon']) {
    const diagrams = [1, 2, 3].map(n => ({ ...drawn, title: `Flow ${n}`, file: join(panes, '..', `${job}-${n}.png`) }))
    for (const d of diagrams) copyFileSync(drawn.file, d.file)
    writeFileSync(join(panes, `job-job-${job}.json`), JSON.stringify({ diagrams }))
  }
  const push = read('1001-push-gizmo')
  const jira = read('1005-jira-handed')
  const log = join(jira.images[0], '..', 'run.log')
  writeFileSync(log, 'boom\n')
  const { result: _, ...waiting } = jira
  for (const n of [1, 2, 3, 4, 5, 6]) {
    writeFileSync(join(approvals, `201${n}-push.json`), JSON.stringify({ ...push, id: `201${n}-push` }))
    writeFileSync(join(approvals, `202${n}-jira.json`), JSON.stringify({ ...waiting, id: `202${n}-jira`, status: 'pending', files: [log] }))
  }
}

async function open() {
  const w = await world({ pushesTo: 'github.com/jd/gizmo' })
  withLogs(w)
  for (const name of STUBS) writeFileSync(join(w.bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const home = join(w.root, 'dominus-home')
  mkdirSync(home, { recursive: true })
  Object.assign(w.env, offlineEnv(w.root, new URL(w.env.JIRA_SITE).port), { DOMINUS_HOME: home })
  try {
    const d = await w.dominusd()
    const token = name => readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', name), 'utf8').trim()
    addData(w)
    await d.call('POST', '/v1/prs/refresh?wait=true')
    const settings = JSON.parse(readFileSync(w.box.env.AGENT_HUB_SETTINGS, 'utf8'))
    return { w, d, settings, secrets: { user: token('api.token'), mcp: token('mcp.token') } }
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
const LOG_PLACES = [`${STORE}/upload-worker`, 'local/petstore/api']
const PIPELINES = [`https://${GITLAB_HOST}/platform/api/-/pipelines/4512`]
const nameOf = o => `${o.method} ${o.path}`
const ENDS_THE_WORLD = 'POST /v1/stop'

const placesOf = w => [join(w.root, 'projects', REPO_NAME), join(w.root, 'projects', 'api'), join(w.root, 'no-such-folder'), join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'api.token')]

async function sweepWorld({ token, seed, examples, phases }) {
  const asked = operations.filter(o => (token === 'stranger' ? BOUND_ROUTES.has(nameOf(o)) : nameOf(o) !== ENDS_THE_WORLD))
  const { w, d, secrets, settings } = await open()
  try {
    const only = asked.length < operations.length ? asked.map(o => o.op.operationId) : []
    const { isOk, output, sent } = await sweep({ dir: join(w.root, 'fuzz'), socket: w.sock, secrets, caller: String(w.monPid), places: placesOf(w), values: { place: LOG_PLACES, target: PIPELINES }, settings: token === 'user' ? settings : {}, token, seed, examples, phases, only })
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

/** @param {{ seed: number, cases?: number, seconds?: number, at?: number }} o */
export async function runRounds({ seed: first, cases = 1, seconds = 0, at }) {
  const why = missing()
  if (why) throw new Error(why)
  const until = performance.now() + seconds * 1000
  let seed = at ?? first
  let failed = 0
  let n = 0
  do {
    const sweeps = await round({ seed })
    const bad = sweeps.filter(s => s.problems.length)
    for (const s of bad) console.log(`${s.output}\n${s.problems.join('\n')}\n`)
    console.log(`seed ${seed}: ${sweeps.map(s => `${s.token} ${s.sent.length} requests, ${s.reached.length} operations answered 2xx`).join('; ')}`)
    n += sweeps.reduce((sum, s) => sum + s.sent.length, 0)
    if (bad.length) {
      failed++
      console.log(`To see this again: npm run fuzz -- api --seed=${seed} --cases=1\n`)
    }
    seed++
  } while (at === undefined && (n < cases || performance.now() < until))
  return { n, failed }
}
