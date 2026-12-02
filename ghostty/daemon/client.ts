// For a client of dominusd's API: start it when nothing answers on its
// socket, and call it. The desktop app has its own copy of this in
// desktop/src/main/api.ts, as it runs in Electron rather than this Node.

import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { file } from '../core/contract.ts'
import { logger } from '../core/log.ts'
import { bin } from '../core/paths.ts'

const log = logger('client')

export type ApiReply = { status: number; body: unknown }

export function call(method: string, path: string, body?: unknown, socketPath = file('api')): Promise<ApiReply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const req = request(
      { socketPath, path, method, timeout: 30_000, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} },
      res => {
        const parts: Buffer[] = []
        res.on('data', (d: Buffer) => parts.push(d))
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8')
          let parsed: unknown = text
          if ((res.headers['content-type'] ?? '').includes('json') && text) parsed = JSON.parse(text)
          resolve({ status: res.statusCode ?? 0, body: parsed })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('dominusd gave no answer in 30 s')))
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

const answers = async (socketPath: string): Promise<boolean> => {
  try {
    return (await call('GET', '/v1/health', undefined, socketPath)).status === 200
  } catch {
    return false
  }
}

// Starts bin/dominusd when nothing answers, and waits up to `waitMs` for it.
export async function ensureApi(socketPath = file('api'), waitMs = 5000): Promise<boolean> {
  if (await answers(socketPath)) return true
  log.info('dominusd starting', {})
  const child = spawn(bin('dominusd'), [], { detached: true, stdio: 'ignore' })
  child.on('error', err => log.error('dominusd not started', { err }))
  child.unref()
  const end = Date.now() + waitMs
  while (Date.now() < end) {
    if (await answers(socketPath)) return true
    await sleep(100)
  }
  log.error('dominusd not answering', { path: socketPath, ms: waitMs })
  return false
}
