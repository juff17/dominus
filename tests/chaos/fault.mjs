import childProcess from 'node:child_process'
import fs from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { hasGap, withGap } from '../fuzz/gap.mjs'

/**
 * @typedef {{ on: 'save' | 'run', match: string, nth?: number, when: 'before' | 'after' }} Kill
 * @typedef {{ full?: string[], kill?: Kill }} Plan
 */

const planFile = process.env.CHAOS_PLAN ?? ''
const real = { ...fs }
const { spawn } = childProcess
let was = ''
let seen = 0

/** @returns {Plan} */
function plan() {
  const text = real.existsSync(planFile) ? real.readFileSync(planFile, 'utf8') : ''
  if (text !== was) {
    was = text
    seen = 0
  }
  return text ? JSON.parse(text) : {}
}

/** @template T @param {Kill['on']} on @param {string} what @param {() => T} act @returns {T} */
function killAround(on, what, act) {
  const { kill } = plan()
  if (kill?.on !== on || !new RegExp(kill.match).test(what) || ++seen !== (kill.nth ?? 1)) return act()
  if (kill.when === 'after') act()
  process.kill(process.pid, 'SIGKILL')
  throw new Error('killed')
}

const pathOf = target => (typeof target === 'number' ? real.readlinkSync(`/proc/self/fd/${target}`) : String(target))
const isFull = path => (plan().full ?? []).some(dir => path.startsWith(dir))
const noSpace = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', errno: -28, syscall: 'write' })

/** @param {'writeFileSync' | 'appendFileSync' | 'writeSync'} name */
function halfWritten(name) {
  return (target, data, ...rest) => {
    const path = pathOf(target)
    if (!isFull(path)) return Reflect.apply(real[name], fs, [target, data, ...rest])
    const bytes = Buffer.from(data)
    Reflect.apply(real[name], fs, [target, bytes.subarray(0, bytes.length / 2), ...(name === 'writeSync' ? [] : rest)])
    throw noSpace()
  }
}

Object.assign(fs, {
  writeFileSync: halfWritten('writeFileSync'),
  appendFileSync: halfWritten('appendFileSync'),
  writeSync: halfWritten('writeSync'),
  renameSync: (from, to) => killAround('save', String(to), () => real.renameSync(from, to)),
})
childProcess.spawn = /** @type {typeof spawn} */ ((...args) => killAround('run', [args[0], ...(Array.isArray(args[1]) ? args[1] : [])].join(' '), () => Reflect.apply(spawn, childProcess, args)))
syncBuiltinESMExports()

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context)
    return hasGap(url) ? { ...loaded, source: withGap(url, String(loaded.source)) } : loaded
  },
})
