import { Socket } from 'node:net'

const connect = Socket.prototype.connect

Socket.prototype.connect = function (...args) {
  const given = Array.isArray(args[0]) ? args[0][0] : args[0]
  const o = typeof given === 'object' && given !== null ? given : typeof given === 'number' ? { port: given, host: args[1] } : { path: given }
  const isAllowed = Number(o.port) > 0 && Number(o.port) === Number(process.env.FUZZ_ONLY_PORT)
  const isLocal = Boolean(o.path) || (isAllowed && ['127.0.0.1', 'localhost'].includes(o.host ?? 'localhost'))
  if (isLocal) return Reflect.apply(connect, this, args)
  process.nextTick(() => this.destroy(Object.assign(new Error('The fuzzer has no network'), { code: 'ENETUNREACH' })))
  return this
}
