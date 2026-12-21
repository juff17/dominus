import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { check, spec, validate } from '../e2e/openapi.mjs'
import { world } from '../e2e/world.mjs'
import { withLogs } from '../fixtures/logs/box.mjs'
import { SPELLINGS, TOKENS, isStranger, mayCall, operations, requestFor, servedBy } from './api-cases.mjs'
import { mixed, rng } from './rng.mjs'

const SLOW_MS = 20_000
const STREAM_MS = 100
const ROUND = 2000
const STUBS = ['ssh', 'curl', 'wget', 'secret-tool', 'xdg-open', 'xdg-mime', 'notify-send', 'gdbus', 'hyprctl', 'swaymsg', 'wmctrl', 'konsole', 'systemctl', 'code']

/**
 * @typedef {ReturnType<typeof requestFor>} Case
 * @typedef {{ status: number, type: string, raw: Buffer, body: unknown, head: string }} Answer
 * @typedef {{ seed: number, operation: string, token: string, why: string, request: string }} Found
 */

/** @returns {Promise<Answer>} */
function send(socketPath, c, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: c.path, method: c.method, headers }, res => {
      const parts = []
      const type = res.headers['content-type'] ?? ''
      const done = () => {
        clearTimeout(slow)
        const raw = Buffer.concat(parts)
        let body = /** @type {unknown} */ (raw.toString())
        if (type.includes('json')) {
          try {
            body = JSON.parse(raw.toString())
          } catch {
            body = undefined
          }
        }
        resolve({ status: res.statusCode ?? 0, type, raw, body, head: res.rawHeaders.join('\n') })
        res.destroy()
      }
      res.on('data', d => parts.push(d))
      res.on('end', done)
      res.on('error', reject)
      if (type.includes('event-stream')) setTimeout(done, STREAM_MS)
    })
    const slow = setTimeout(() => req.destroy(new Error(`no answer in ${SLOW_MS / 1000} s`)), SLOW_MS)
    req.on('error', err => {
      clearTimeout(slow)
      reject(err)
    })
    if (c.body) req.write(c.body)
    req.end()
  })
}

/**
 * @param {Case} c
 * @param {Answer} res
 * @param {string[]} secrets
 */
export function judge(c, res, secrets) {
  const why = []
  if (secrets.some(s => res.raw.includes(s) || res.head.includes(s))) why.push('the answer holds a token')
  const isRefused = res.status === 401 || res.status === 403
  if (res.status >= 500) why.push(`answered ${res.status}: ${res.raw.toString().slice(0, 300)}`)
  const served = servedBy(c.method, c.path)
  if (!mayCall(served ?? c.op, c.token) && !isRefused) why.push(`answered ${res.status} to a token without the ${c.op.op['x-scope']} scope`)
  if (isStranger(c) && !isRefused) why.push(`answered ${res.status} to a caller that is no agent`)
  if (c.token !== 'none' && res.status === 401) why.push('did not know a good token')
  if (c.headers['dominus-caller'] === 'CALLER' && Object(res.body).type === 'unknown-caller') why.push('did not know a good caller')
  if (served) why.push(...check(c.method, served.path, res))
  else if (res.status < 400) why.push(`answered ${res.status} at a path the spec does not have`)
  else why.push(...validate(spec.components.schemas.Problem, res.body))
  if (served === c.op && c.isBad && res.status < 300) why.push(`answered ${res.status} to a request the spec makes invalid`)
  return why
}

const curl = c => {
  const q = s => `'${s.replaceAll("'", `'\\''`)}'`
  const heads = Object.entries(c.headers).map(([k, v]) => `-H ${q(`${k}: ${v}`)}`)
  const body = c.body?.toString() ?? ''
  const isText = Buffer.from(body).equals(c.body ?? Buffer.alloc(0))
  const shown = isText ? q(body.replace(/(.)\1{200,}/g, (m, ch) => `${ch}<${m.length} times>`)) : `<${c.body?.length} bytes, base64 ${c.body?.toString('base64').slice(0, 200)}>`
  return [`${c.method} ${q(c.path)}`, ...heads, ...(c.body ? [`-d ${shown}`] : [])].join(' ')
}

function idsIn(v, into = new Set()) {
  if (Array.isArray(v)) for (const x of v) idsIn(x, into)
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && x.length < 200 && /(^id|^key|^name|^file|^ref|Id|Key)$/.test(k)) into.add(x)
      else idsIn(x, into)
    }
  return into
}

function hiddenErrors(dir) {
  if (!existsSync(dir)) return ['dominusd wrote no log']
  const lines = readdirSync(dir).flatMap(f => readFileSync(join(dir, f), 'utf8').split('\n'))
  return lines.filter(l => / ERROR dominusd: (action failed|request failed|snapshot failed|crashed) /.test(l) || (/ (ERROR|WARN) /.test(l) && /\b(TypeError|RangeError|ReferenceError)\b/.test(l)))
}

async function open() {
  const w = await world({ pushesTo: 'github.com/jl/gad' })
  withLogs(w)
  for (const name of STUBS) writeFileSync(join(w.bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const home = join(w.root, 'dominus-home')
  mkdirSync(home, { recursive: true })
  Object.assign(w.env, {
    DOMINUS_HOME: home,
    NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, 'offline.mjs')).href}`,
    FUZZ_ONLY_PORT: new URL(w.env.JIRA_SITE).port,
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CEILING_DIRECTORIES: w.root,
  })
  try {
    const d = await w.dominusd()
    const token = name => readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', name), 'utf8').trim()
    return { w, d, tokens: { user: token('api.token'), mcp: token('mcp.token') } }
  } catch (err) {
    await w.close()
    throw err
  }
}

/** @param {{ seed: number, cases: number, until: number, say: (f: Found) => void, sent: Set<string> }} o */
async function round({ seed, cases, until, say, sent }) {
  const r = rng(seed)
  const next = () => rng(mixed(seed, n))
  const { w, d, tokens } = await open()
  const secrets = Object.values(tokens)
  const authorization = { none: undefined, mcp: `Bearer ${tokens.mcp}`, user: `Bearer ${tokens.user}` }
  /** @type {Map<string, string[]>} */
  const ids = new Map()
  const ctx = {
    get ids() {
      return [...ids.values()].flat()
    },
    idsUnder: part => ids.get(part) ?? [],
    places: [join(w.root, 'projects', 'gad'), join(w.root, 'projects', 'api'), join(w.root, 'no-such-folder'), join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'api.token')],
  }
  /** @type {Found[]} */
  const found = []
  let n = 0
  let isDown = false
  const worked = { none: 0, mcp: 0, user: 0 }
  const learn = (c, res) => {
    if (res.status >= 300 || typeof res.body !== 'object') return
    const part = c.op.path.split('/')[2]
    ids.set(part, [...new Set([...(ids.get(part) ?? []), ...idsIn(res.body)])].slice(0, 60))
  }
  const ask = async c => {
    n++
    sent.add(`${c.token} ${c.op.method} ${c.op.path}`)
    const auth = authorization[c.token]
    const headers = { ...c.headers, ...(auth ? { authorization: auth } : {}) }
    if (headers['dominus-caller'] === 'CALLER') headers['dominus-caller'] = String(w.monPid)
    let why
    try {
      const res = await send(w.sock, c, headers)
      why = judge(c, res, secrets)
      learn(c, res)
      if (res.status < 300) worked[c.token]++
    } catch (err) {
      why = [err instanceof Error ? err.message : String(err)]
    }
    if (d.child.exitCode !== null || d.child.signalCode !== null) {
      isDown = true
      why.push(`dominusd exited ${d.child.exitCode ?? d.child.signalCode}: ${d.stderr().slice(-2000)}`)
    }
    if (!why.length) return
    fail(`${c.op.method} ${c.op.path}`, c.token, why.join('; '), curl(c))
  }
  const fail = (operation, token, why, asked) => {
    const f = { seed, operation, token, why, request: asked }
    found.push(f)
    say(f)
  }
  const isOver = () => isDown || performance.now() > until
  try {
    const lists = operations.filter(o => o.method === 'GET' && !o.path.includes('{'))
    for (const o of lists) if (!isOver()) await ask(requestFor(next(), o, 'user', ctx, { isTame: true }))
    for (const token of TOKENS) for (const o of operations) if (!isOver()) await ask(requestFor(next(), o, token, ctx, { isTame: token !== 'none' }))
    for (const o of operations.filter(x => !mayCall(x, 'mcp'))) for (let s = 1; s < SPELLINGS.length; s++) if (!isOver()) await ask(requestFor(next(), o, r.chance(0.8) ? 'mcp' : 'none', ctx, { isTame: true, spelling: s }))
    const forMcp = operations.filter(o => mayCall(o, 'mcp'))
    for (let i = 0; i < cases && !isOver(); i++) {
      const token = r.pick(['none', 'mcp', 'mcp', 'user', 'user', 'user', 'user'])
      await ask(requestFor(next(), r.pick(token === 'mcp' && r.chance(0.8) ? forMcp : operations), token, ctx, { spelling: r.chance(0.15) ? r.int(SPELLINGS.length) : 0 }))
    }
    const health = operations.find(o => o.path === '/v1/health')
    if (health && !isDown) await ask(requestFor(next(), health, 'user', ctx, { isTame: true }))
    for (const line of hiddenErrors(join(w.box.env.XDG_STATE_HOME, 'agent-hub', 'logs'))) fail('dominusd log', 'user', line.slice(0, 1000), 'any request of this round')
  } finally {
    await w.close()
  }
  return { n, found, worked }
}

/** @param {{ seed: number, cases?: number, rounds?: number, seconds?: number, say?: (f: Found) => void }} o */
export async function fuzz({ seed, cases = ROUND, rounds = 1, seconds = Number.POSITIVE_INFINITY, say = () => {} }) {
  const until = performance.now() + seconds * 1000
  /** @type {Found[]} */
  const found = []
  /** @type {Set<string>} */
  const sent = new Set()
  const worked = { none: 0, mcp: 0, user: 0 }
  let n = 0
  for (let i = 0; i < rounds && performance.now() < until; i++) {
    const ran = await round({ seed: seed + i, cases, until, say, sent })
    n += ran.n
    for (const token of TOKENS) worked[token] += ran.worked[token]
    found.push(...ran.found)
  }
  return { n, found, sent, worked }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = name => {
    const text = process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1]
    if (text !== undefined && !/^[1-9]\d*$/.test(text)) {
      console.error(`--${name} is a whole number from 1, not ${JSON.stringify(text)}`)
      process.exit(2)
    }
    return text
  }
  const seed = Number(arg('seed') ?? Date.now()) % 1e9
  const seconds = arg('seconds')
  const cases = arg('cases')
  /** @type {Map<string, number>} */
  const shown = new Map()
  const { n, found, worked } = await fuzz({
    seed,
    cases: cases ? Number(cases) : undefined,
    rounds: seconds ? Number.POSITIVE_INFINITY : 1,
    seconds: seconds ? Number(seconds) : undefined,
    say: f => {
      const kind = `${f.operation} ${f.token} ${f.why.slice(0, 60)}`
      const times = shown.get(kind) ?? 0
      shown.set(kind, times + 1)
      if (times < 2) console.log(`${f.operation} with ${f.token === 'none' ? 'no token' : `the ${f.token} token`}: ${f.why}\n  ${f.request}\n  npm run fuzz:api -- --seed=${f.seed}${cases ? ` --cases=${cases}` : ''}\n`)
    },
  })
  console.log(`${n} requests from seed ${seed}, ${worked.mcp} answered 2xx for the MCP token and ${worked.user} for the user's: ${found.length ? `${found.length} failed, ${shown.size} kinds` : 'none failed'}`)
  process.exit(found.length || !worked.mcp || !worked.user ? 1 : 0)
}
