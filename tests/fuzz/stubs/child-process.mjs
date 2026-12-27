import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

/** @type {string[][]} */
export const started = []

const checked = (cmd, args = []) => {
  for (const word of [cmd, ...args]) if (typeof word !== 'string' || word.includes('\0')) throw new TypeError('The argument must be a string without null bytes')
  started.push([cmd, ...args])
}

export function spawn(cmd, args) {
  checked(cmd, args)
  const stdio = [new PassThrough(), new PassThrough(), new PassThrough(), new PassThrough()]
  const child = Object.assign(new EventEmitter(), { pid: 4_194_305, stdio, stdin: stdio[0], stdout: stdio[1], stderr: stdio[2], unref() {}, kill: () => true })
  setImmediate(() => {
    child.emit('spawn')
    stdio[1].end('said')
    stdio[2].end()
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
  })
  return child
}

export function execFile(cmd, args, _options, done) {
  checked(cmd, args)
  setImmediate(() => done(null, '', ''))
  return { stdin: { end() {} } }
}

export function spawnSync(cmd, args) {
  checked(cmd, args)
  return { status: 1, stdout: '', stderr: '' }
}

export const execFileSync = (cmd, args) => {
  checked(cmd, args)
  return ''
}
