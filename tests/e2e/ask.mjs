import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { check } from './openapi.mjs'

export function asker(d) {
  const call = async (method, path, body, headers) => {
    const res = await d.call(method, path, body, headers)
    assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
    return res
  }
  return {
    call,
    get: path => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
    put: (path, body) => call('PUT', path, body),
    patch: (path, body) => call('PATCH', path, body),
    del: path => call('DELETE', path),
    snapshot: async () => (await call('GET', '/v1/snapshot')).body,
  }
}

export async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(100)
  }
}

export const asAgentOf = (w, pid = w.monPid) => ({ authorization: `Bearer ${readFileSync(join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()}`, 'dominus-caller': String(pid) })
