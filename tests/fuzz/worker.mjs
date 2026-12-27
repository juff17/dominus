import { existsSync, readFileSync, readdirSync, rmSync, writeSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { caseRng } from './rng.mjs'

const SLOW_MS = 2000
const PARENT = 3
const BUG = /\b(TypeError|RangeError|ReferenceError|SyntaxError: Invalid regular|Cannot read propert|is not a function|is not iterable|Maximum call stack|Cannot set propert|Cannot convert)/
const FAILED = / (ERROR|WARN) /

const { target, seed, first, step, cases, until, root } = JSON.parse(process.argv[2])
const ascii = text => text.replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
function tell(message) {
  const bytes = Buffer.from(`${ascii(JSON.stringify(message))}\n`)
  for (let sent = 0; sent < bytes.length; ) sent += writeSync(PARENT, bytes, sent)
}
const logs = process.env.AGENT_HUB_LOG_DIR ?? ''

let at = first
const whyThrown = err => (err instanceof Error ? `${err.name}: ${err.message}\n${(err.stack ?? '').split('\n').slice(1, 6).join('\n')}` : `threw ${String(err)}`)
for (const event of ['uncaughtException', 'unhandledRejection'])
  process.on(event, err => {
    tell({ at, found: `${event} ${whyThrown(err)}` })
    process.exit(1)
  })

function polluted() {
  const keys = Object.getOwnPropertyNames(Object.prototype).filter(k => !builtIn.has(k))
  const statics = Object.getOwnPropertyNames(Object).filter(k => !objectOwn.has(k))
  for (const k of keys) delete Object.prototype[k]
  for (const k of statics) delete Object[k]
  return [...keys.map(k => `Object.prototype.${k}`), ...statics.map(k => `Object.${k}`)]
}
const builtIn = new Set(Object.getOwnPropertyNames(Object.prototype))
const objectOwn = new Set(Object.getOwnPropertyNames(Object))

function loggedBug(expected) {
  if (!existsSync(logs)) return ''
  let found = ''
  for (const name of readdirSync(logs)) {
    const path = join(logs, name)
    found ||= readFileSync(path, 'utf8').split('\n').find(l => FAILED.test(l) && BUG.test(l) && !expected?.test(l)) ?? ''
    rmSync(path, { force: true })
  }
  return found
}

async function outcome(fuzzer, n) {
  const started = performance.now()
  let found = ''
  try {
    found = await fuzzer.run(caseRng(seed, n), n)
  } catch (err) {
    found = whyThrown(err)
  }
  const ms = performance.now() - started
  const bad = polluted()
  const logged = loggedBug(fuzzer.expected)
  if (found) return { found }
  if (bad.length) return { found: `changed ${bad.join(', ')} for the whole process` }
  if (logged) return { found: `an error only the log shows: ${logged.slice(0, 1500)}` }
  return ms > (fuzzer.limitMs?.() ?? SLOW_MS) ? { slow: Math.round(ms) } : {}
}

if (process.env.FUZZ_GAP) {
  const { file, from, to } = JSON.parse(process.env.FUZZ_GAP)
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context)
      if (!url.endsWith(file)) return loaded
      const source = String(loaded.source)
      if (!source.includes(from)) throw new Error(`${file} has no ${from} to take out`)
      return { ...loaded, source: source.replace(from, () => to) }
    },
  })
}

const { open } = await import(pathToFileURL(join(import.meta.dirname, 'targets', `${target}.mjs`)).href)
const fuzzer = await open(root)
let done = 0
for (; done < cases && Date.now() < until; done++, at += step) {
  tell({ at })
  const o = await outcome(fuzzer, at)
  const again = o.slow ? await outcome(fuzzer, at) : o
  const why = again.found ?? (again.slow ? `took ${again.slow} ms` : '')
  if (why) tell({ at, found: why, input: fuzzer.shown?.() })
}
await fuzzer.close?.()
tell({ done, notes: fuzzer.notes?.() })
process.exit(0)
