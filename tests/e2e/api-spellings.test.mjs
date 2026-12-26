import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { BOUND_ROUTES } from '../../backend/daemon/auth.ts'
import { SPELLINGS } from '../fuzz/spellings.mjs'
import { operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

const isOpen = o => o.op['x-scope'] === 'public' || BOUND_ROUTES.has(`${o.method} ${o.path}`)

function servedBy(method, path) {
  try {
    return operationOf(method, new URL(path, 'http://dominusd').pathname)
  } catch {
    return null
  }
}

test('however a route the MCP token may not call is spelled, that token and no token are refused', async () => {
  const w = await world()
  try {
    const d = await w.dominusd()
    const mcp = { authorization: `Bearer ${readFileSync(join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()}`, 'dominus-caller': String(w.monPid) }
    const closed = operations.filter(o => !isOpen(o))
    assert.ok(closed.length > 50, `only ${closed.length} routes are closed to the MCP token`)
    const letThrough = []
    for (const o of closed)
      for (const [name, spell] of SPELLINGS) {
        const path = spell(o.path.replace(/\{\w+\}/g, '1003-retry'))
        const served = servedBy(o.method, path)
        if (served && isOpen(served)) continue
        const body = o.op.requestBody ? {} : undefined
        const got = [(await d.call(o.method, path, body, mcp)).status, (await d.call(o.method, path, body, { authorization: '' })).status]
        if (got.some(s => s !== 401 && s !== 403)) letThrough.push(`${o.method} ${path} (${name}): ${got.join(', ')}`)
      }
    assert.deepEqual(letThrough, [])
  } finally {
    await w.close()
  }
})
