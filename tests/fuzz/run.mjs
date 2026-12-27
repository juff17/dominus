import { spawn } from 'node:child_process'
import { appendFileSync, readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import * as api from './api.mjs'
import { box } from './box.mjs'

const HANG_MS = 30_000
const SHOWN = 12
const DEFAULT_SECONDS = 60
const FLAGS = ['seed', 'cases', 'seconds', 'at', 'jobs']

/** @typedef {{ at: number, why: string, input?: string }} Found */
/** @typedef {{ target: string, seed: number, cases?: number, seconds?: number, at?: number, jobs?: number, hangMs?: number, env?: Record<string, string>, say?: (f: Found) => void }} Fuzz */
/** @typedef {{ n: number, found: Found[], notes: Record<string, number> }} Ran */

export const FUZZERS = ['api', ...readdirSync(join(import.meta.dirname, 'targets')).map(f => f.replace(/\.mjs$/, ''))].sort()

/** @param {Record<string, unknown>} plan @param {{ hangMs: number, env: Record<string, string>, found: (f: Found) => void }} o @returns {Promise<{ n: number, notes: Record<string, number> }>} */
async function shard(plan, { hangMs, env, found }) {
  const b = box()
  const child = spawn(process.execPath, [join(import.meta.dirname, 'worker.mjs'), JSON.stringify({ ...plan, root: b.root })], { cwd: join(b.root, 'work'), env: { ...b.env, ...env }, stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
  let at = -1
  let n = 0
  /** @type {{ n: number, notes: Record<string, number> } | null} */
  let ended = null
  let isHung = false
  let said = ''
  child.stderr?.setEncoding('utf8').on('data', text => {
    said = (said + text).slice(-4000)
  })
  const hung = setTimeout(() => {
    isHung = true
    child.kill('SIGKILL')
  }, hangMs)
  const lines = createInterface({ input: /** @type {import('node:stream').Readable} */ (child.stdio[3]) })
  lines.on('line', line => {
    hung.refresh()
    const m = JSON.parse(line)
    if (m.found) found({ at: m.at, why: m.found, input: m.input })
    else if (m.done !== undefined) ended = { n: m.done, notes: m.notes ?? {} }
    else {
      if (at >= 0) n++
      at = m.at
    }
  })
  const [exit] = await Promise.all([new Promise(resolve => child.once('close', (code, signal) => resolve(code ?? signal))), new Promise(resolve => lines.once('close', resolve))])
  clearTimeout(hung)
  b.cleanup()
  if (ended) return ended
  found({ at: Math.max(at, 0), why: isHung ? `no answer in ${hangMs / 1000} s` : `the fuzzer's process ended with ${exit}: ${said.trim()}` })
  return { n, notes: {} }
}

/** @param {Fuzz} o @returns {Promise<Ran>} */
export async function fuzz({ target, seed, cases = Number.MAX_SAFE_INTEGER, seconds, at, jobs = availableParallelism(), hangMs = HANG_MS, env = {}, say = () => {} }) {
  const until = seconds === undefined ? Number.MAX_SAFE_INTEGER : Date.now() + seconds * 1000
  /** @type {Found[]} */
  const found = []
  const add = f => {
    found.push(f)
    say(f)
  }
  const plans = at === undefined ? Array.from({ length: Math.min(jobs, cases) }, (_, k) => ({ first: k, step: Math.min(jobs, cases), cases: Math.ceil((cases - k) / Math.min(jobs, cases)) })) : [{ first: at, step: 1, cases: 1 }]
  const ran = await Promise.all(plans.map(p => shard({ target, seed, until, ...p }, { hangMs, env, found: add })))
  /** @type {Record<string, number>} */
  const notes = {}
  for (const s of ran) for (const [k, v] of Object.entries(s.notes)) notes[k] = (notes[k] ?? 0) + v
  return { n: ran.reduce((sum, s) => sum + s.n, 0), found, notes }
}

export const repeatOf = (target, seed, at) => `npm run fuzz -- ${target} --seed=${seed} --at=${at}`

/** @param {string} target @param {{ seed: number, asked?: number, n: number, failed: number }} r */
export function verdictOf(target, { seed, asked, n, failed }) {
  const isShort = asked !== undefined && n < asked
  const text = `${target}: ${n} cases from seed ${seed}, ${failed ? `${failed} failed` : 'none failed'}${isShort ? `, and it stopped before the ${asked} asked for` : ''}`
  return { text, exit: failed || isShort || n === 0 ? 1 : 0 }
}

/** @typedef {{ target: string, seed: number, cases?: number, seconds?: number, at?: number, jobs?: number }} Asked */

/** @param {string[]} argv @returns {Asked} */
export function parseArgs(argv) {
  const [target = '', ...rest] = argv
  /** @type {Record<string, number>} */
  const out = {}
  if (!FUZZERS.includes(target)) throw new Error(`Pick a fuzzer: ${FUZZERS.join(', ')}`)
  for (const word of rest) {
    const m = /^--(\w+)=(\d+)$/.exec(word)
    if (!m || !FLAGS.includes(m[1]) || (m[1] !== 'at' && m[1] !== 'seed' && Number(m[2]) < 1)) throw new Error(`${word} is not one of ${FLAGS.map(f => `--${f}=N`).join(', ')}, with a whole number`)
    out[m[1]] = Number(m[2])
  }
  return { target, ...out, seed: (out.seed ?? Date.now()) % 1e9 }
}

/** @param {Asked} o */
async function runLocal(o) {
  const kinds = new Map()
  const { n, found, notes } = await fuzz({
    ...o,
    say: f => {
      const kind = f.why.split('\n')[0].replace(/"(?:[^"\\]|\\.)*"/g, '"…"').replace(/\d+/g, 'N').slice(0, 160)
      const had = kinds.get(kind) ?? 0
      kinds.set(kind, had + 1)
      if (had) return
      if (kinds.size > SHOWN) return console.log(`${kind}\n  To see this again: ${repeatOf(o.target, o.seed, f.at)}\n`)
      console.log(`${f.why}${f.input ? `\n  input: ${f.input.slice(0, 2000)}` : ''}\n  To see this again: ${repeatOf(o.target, o.seed, f.at)}\n`)
    },
  })
  for (const [kind, times] of kinds) if (times > 1) console.log(`${times} times: ${kind}`)
  if (Object.keys(notes).length) console.log(`reached: ${Object.entries(notes).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  return { n, failed: found.length }
}

async function main() {
  if (process.argv[2] === '--list') {
    console.log(JSON.stringify(FUZZERS))
    return 0
  }
  const o = parseArgs(process.argv.slice(2))
  if (o.cases === undefined && o.at === undefined) o.seconds ??= DEFAULT_SECONDS
  const r = o.target === 'api' ? await api.runRounds(o) : await runLocal(o)
  const { text, exit } = verdictOf(o.target, { seed: o.seed, asked: o.at === undefined ? o.cases : 1, ...r })
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
  return exit
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(130))
  try {
    process.exitCode = await main()
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 2
  }
}
