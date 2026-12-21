import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { check, spec, validate } from '../e2e/openapi.mjs'
import { world } from '../e2e/world.mjs'
import { withLogs } from '../fixtures/logs/box.mjs'
import { SPELLINGS, TOKENS, mayCall, operations, requestFor, servedBy } from './api-cases.mjs'
import { rng } from './rng.mjs'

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
  if (!mayCall(c.op, c.token) && !isRefused) why.push(`answered ${res.status} to a token without the ${c.op.op['x-scope']} scope`)
  const served = servedBy(c.method, c.path)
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
    } catch (err) {
      why = [err instanceof Error ? err.message : String(err)]
    }
    if (d.child.exitCode !== null || d.child.signalCode !== null) {
      isDown = true
      why.push(`dominusd exited ${d.child.exitCode ?? d.child.signalCode}: ${d.stderr().slice(-2000)}`)
    }
    if (!why.length) return
    const f = { seed, operation: `${c.op.method} ${c.op.path}`, token: c.token, why: why.join('; '), request: curl(c) }
    found.push(f)
    say(f)
  }
  const isOver = () => isDown || performance.now() > until
  try {
    const lists = operations.filter(o => o.method === 'GET' && !o.path.includes('{'))
    for (const o of lists) if (!isOver()) await ask(requestFor(r, o, 'user', ctx, { isTame: true }))
    for (const token of TOKENS) for (const o of operations) if (!isOver()) await ask(requestFor(r, o, token, ctx, { isTame: token === 'user' }))
    for (const o of operations.filter(x => !mayCall(x, 'mcp'))) for (let s = 1; s < SPELLINGS.length; s++) if (!isOver()) await ask(requestFor(r, o, r.chance(0.8) ? 'mcp' : 'none', ctx, { isTame: true, spelling: s }))
    for (let i = 0; i < cases && !isOver(); i++) {
      const token = r.pick(['none', 'mcp', 'mcp', 'user', 'user', 'user', 'user'])
      await ask(requestFor(r, r.pick(operations), token, ctx, { spelling: r.chance(0.15) ? r.int(SPELLINGS.length) : 0 }))
    }
  } finally {
    await w.close()
  }
  return { n, found }
}

/** @param {{ seed: number, cases?: number, rounds?: number, seconds?: number, say?: (f: Found) => void }} o */
export async function fuzz({ seed, cases = ROUND, rounds = 1, seconds = Number.POSITIVE_INFINITY, say = () => {} }) {
  const until = performance.now() + seconds * 1000
  /** @type {Found[]} */
  const found = []
  /** @type {Set<string>} */
  const sent = new Set()
  let n = 0
  for (let i = 0; i < rounds && performance.now() < until; i++) {
    const ran = await round({ seed: seed + i, cases, until, say, sent })
    n += ran.n
    found.push(...ran.found)
  }
  return { n, found, sent }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1]
  const seed = Number(arg('seed') ?? Date.now()) % 1e9
  const seconds = arg('seconds')
  const cases = arg('cases')
  /** @type {Map<string, number>} */
  const shown = new Map()
  const { n, found } = await fuzz({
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
  console.log(`${n} requests from seed ${seed}: ${found.length ? `${found.length} failed, ${shown.size} kinds` : 'none failed'}`)
  process.exit(found.length ? 1 : 0)
}
