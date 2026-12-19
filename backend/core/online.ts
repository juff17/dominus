import { connect } from 'node:net'

const API = 'https://api.anthropic.com'
const CONNECT_MS = 4000

export function apiAddress(env: NodeJS.ProcessEnv = process.env): { host: string; port: number } {
  const said = env.HTTPS_PROXY || env.https_proxy || env.ANTHROPIC_BASE_URL || API
  const url = URL.parse(said) ?? new URL(API)
  return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || (url.protocol === 'http:' ? 80 : 443) }
}

export function isOnline(to = apiAddress(), timeoutMs = CONNECT_MS): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(to)
    const done = (ok: boolean) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(ok)
    }
    const timer = setTimeout(done, timeoutMs, false)
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}
