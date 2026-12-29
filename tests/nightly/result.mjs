import { spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'

/** @typedef {{ test: string, commit: string, outcome: OutcomeOf, seconds: number, repeat: string[], said: string, url?: string }} Result */

export const Outcome = /** @type {const} */ ({ Passed: 'passed', Failed: 'failed', TimedOut: 'timed out', DidNotRun: 'did not run' })
/** @typedef {(typeof Outcome)[keyof typeof Outcome]} OutcomeOf */
const KEPT = 6000
const MOST_OUTPUT = 8_000_000
const MOST_REPEATS = 12
const GRACE_MS = 15_000
const REPEATS = /(?:To see this again|Repeat it with|Run it again with): (.+)$/gm

/** @param {string} out @param {string} command */
export function repeatsIn(out, command) {
  const found = [...new Set([...out.matchAll(REPEATS)].map(m => m[1].trim()))]
  return found.length ? found.slice(0, MOST_REPEATS) : [command]
}

/** @param {unknown} v @returns {v is Result} */
export function isResult(v) {
  const r = /** @type {Partial<Result> | null} */ (v)
  return typeof r === 'object' && r !== null && typeof r.test === 'string' && typeof r.commit === 'string' && Object.values(Outcome).some(o => o === r.outcome) && typeof r.seconds === 'number' && Array.isArray(r.repeat) && typeof r.said === 'string'
}

/** @param {string[]} command @param {{ test: string, commit: string, ms: number, cwd: string, graceMs?: number, stop?: AbortSignal, show?: (text: string) => void }} o @returns {Promise<Result>} */
export async function resultOf(command, { test, commit, ms, cwd, graceMs = GRACE_MS, stop, show = () => {} }) {
  const started = performance.now()
  const child = spawn(command[0], command.slice(1), { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', text => {
      out = (out + text).slice(-MOST_OUTPUT)
      show(text)
    })
  }
  /** @param {NodeJS.Signals} signal */
  const kill = signal => {
    if (!child.pid) return
    try {
      process.kill(-child.pid, signal)
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ESRCH') throw err
    }
  }
  let isLate = false
  /** @type {NodeJS.Timeout | undefined} */
  let grace
  const end = () => {
    kill('SIGTERM')
    grace ??= setTimeout(() => {
      kill('SIGKILL')
      child.stdout.destroy()
      child.stderr.destroy()
    }, graceMs)
  }
  const limit = setTimeout(() => {
    isLate = true
    end()
  }, ms)
  stop?.addEventListener('abort', end, { once: true })
  /** @type {number | string} */
  const exit = await new Promise(resolve => {
    child.once('error', err => resolve(err.message))
    child.once('close', (code, signal) => resolve(code ?? signal ?? 'no exit code'))
  })
  clearTimeout(limit)
  clearTimeout(grace)
  stop?.removeEventListener('abort', end)
  kill('SIGKILL')
  const text = stripVTControlCharacters(out).trim()
  const outcome = isLate ? Outcome.TimedOut : exit === 0 && !stop?.aborted ? Outcome.Passed : Outcome.Failed
  const ended = isLate ? `Stopped after its limit of ${ms / 60_000} minutes.` : stop?.aborted ? 'Stopped from outside before it ended.' : `Ended with ${exit}.`
  return {
    test,
    commit,
    outcome,
    seconds: Math.round((performance.now() - started) / 1000),
    repeat: outcome === Outcome.Passed ? [] : repeatsIn(text, command.join(' ')),
    said: outcome === Outcome.Passed ? '' : `${text.slice(-KEPT)}\n${ended}`.trim(),
  }
}
