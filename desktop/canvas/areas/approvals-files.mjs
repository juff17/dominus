import { createHash } from 'node:crypto'

export const hex = (s, n = 40) => createHash('sha1').update(s).digest('hex').slice(0, n)

function ops(a, b) {
  const L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push([' ', a[i], i + 1, j + 1]); i++; j++ }
    else if (i < a.length && (j >= b.length || L[i + 1][j] >= L[i][j + 1])) { out.push(['-', a[i], i + 1, j + 1]); i++ }
    else { out.push(['+', b[j], i + 1, j + 1]); j++ }
  }
  return out
}
const linesOf = t => (t === '' ? [] : t.replace(/\n$/, '').split('\n'))

export function fileDiff(f, full = false) {
  if (f.binary) return `diff --git a/${f.path} b/${f.path}\nindex 0000000..${hex(f.path, 7)}\nBinary files /dev/null and b/${f.path} differ\n`
  const old = linesOf(f.before ?? ''), now = linesOf(f.after ?? ''), all = ops(old, now)
  const from = f.old ?? f.path
  let head = `diff --git a/${from} b/${f.path}\n`
  if (f.old && f.before === f.after) return `${head}similarity index 100%\nrename from ${f.old}\nrename to ${f.path}\n`
  head += `--- ${old.length ? `a/${from}` : '/dev/null'}\n+++ ${now.length ? `b/${f.path}` : '/dev/null'}\n`
  const hits = all.flatMap((o, k) => (o[0] === ' ' ? [] : [k]))
  if (!hits.length) return head
  const spans = []
  if (full) spans.push([0, all.length - 1])
  else for (const k of hits) { const s = Math.max(0, k - 3), e = Math.min(all.length - 1, k + 3), last = spans.at(-1); if (last && s <= last[1] + 1) last[1] = e; else spans.push([s, e]) }
  return head + spans.map(([s, e]) => {
    const part = all.slice(s, e + 1), o = part.filter(x => x[0] !== '+'), n = part.filter(x => x[0] !== '-')
    const fn = all.slice(0, s).reverse().find(x => x[0] !== '+' && /^(export |async |function |describe|class )/.test(x[1]))
    return `@@ -${o.length ? o[0][2] : 0},${o.length} +${n.length ? n[0][3] : 0},${n.length} @@${fn && !full ? ` ${fn[1].slice(0, 60)}` : ''}\n${part.map(x => x[0] + x[1]).join('\n')}\n`
  }).join('')
}

const countsOf = f => {
  if (f.binary) return { add: 0, del: 0 }
  const all = ops(linesOf(f.before ?? ''), linesOf(f.after ?? ''))
  return { add: all.filter(x => x[0] === '+').length, del: all.filter(x => x[0] === '-').length }
}
export const changed = list => list.map(f => ({ ...f, ...countsOf(f), status: f.status ?? (f.old ? 'R' : f.binary || !f.before ? 'A' : !f.after ? 'D' : 'M') }))
export const sum = (list, k) => list.reduce((s, f) => s + f[k], 0)

export const RETRY_FILES = changed([
  {
    path: 'src/checkout/client.ts',
    before: `import { request } from '../http/request.ts'
import { logger } from '../log.ts'
import { withRetry } from './retry.ts'

const log = logger('checkout')

export type Charge = { cart: string; amount: number; currency: string }
export type Receipt = { id: string; paidAt: number }

const PATH = '/v2/charges'

export async function charge(c: Charge): Promise<Receipt> {
  return withRetry(() => send(c))
}

async function send(c: Charge): Promise<Receipt> {
  const r = await request('POST', PATH, { body: c, timeoutMs: 8_000 })
  if (!r.ok) throw new Error(\`charge failed: \${r.status}\`)
  return r.json()
}

export async function refund(id: string, amount: number): Promise<Receipt> {
  const r = await request('POST', \`\${PATH}/\${id}/refunds\`, { body: { amount } })
  if (!r.ok) {
    log.error('refund failed', { id, status: r.status })
    throw new Error(\`refund failed: \${r.status}\`)
  }
  return r.json()
}
`,
    after: `import { randomUUID } from 'node:crypto'
import { request } from '../http/request.ts'
import { logger } from '../log.ts'
import { ServerError, withRetry } from './retry.ts'

const log = logger('checkout')

export type Charge = { cart: string; amount: number; currency: string }
export type Receipt = { id: string; paidAt: number }

const PATH = '/v2/charges'

export async function charge(c: Charge): Promise<Receipt> {
  const key = randomUUID()
  return withRetry(() => send(c, key))
}

async function send(c: Charge, key: string): Promise<Receipt> {
  const r = await request('POST', PATH, { body: c, timeoutMs: 8_000, headers: { 'Idempotency-Key': key } })
  if (r.status >= 500) throw new ServerError(r.status)
  if (!r.ok) throw new Error(\`charge failed: \${r.status}\`)
  return r.json()
}

export async function refund(id: string, amount: number): Promise<Receipt> {
  const r = await request('POST', \`\${PATH}/\${id}/refunds\`, { body: { amount } })
  if (!r.ok) {
    log.error('refund failed', { id, status: r.status })
    throw new Error(\`refund failed: \${r.status}\`)
  }
  return r.json()
}
`,
  },
  {
    path: 'src/checkout/retry.ts',
    before: `const FIRST_WAIT_MS = 200

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await run()
    } catch (err) {
      await sleep(FIRST_WAIT_MS * 2 ** n)
    }
  }
}
`,
    after: `const FIRST_WAIT_MS = 200
const MOST_TRIES = 3

export class ServerError extends Error {
  constructor(readonly status: number) {
    super(\`the payment server answered \${status}\`)
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await run()
    } catch (err) {
      if (!(err instanceof ServerError) || n >= MOST_TRIES) throw err
      await sleep(FIRST_WAIT_MS * 2 ** (n - 1))
    }
  }
}
`,
  },
  {
    path: 'test/checkout/retry.test.ts',
    before: `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withRetry } from '../../src/checkout/retry.ts'

test('a charge that works runs once', async () => {
  let n = 0
  await withRetry(async () => ++n)
  assert.equal(n, 1)
})
`,
    after: `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ServerError, withRetry } from '../../src/checkout/retry.ts'

test('a charge that works runs once', async () => {
  let n = 0
  await withRetry(async () => ++n)
  assert.equal(n, 1)
})

test('a 5xx is tried three times', async () => {
  let n = 0
  await assert.rejects(withRetry(async () => { n++; throw new ServerError(503) }))
  assert.equal(n, 3)
})

test('a declined card is not tried again', async () => {
  let n = 0
  await assert.rejects(withRetry(async () => { n++; throw new Error('declined') }))
  assert.equal(n, 1)
})
`,
  },
])

export const REBASE_FILES = changed([
  { path: 'src/http/limits.ts', before: `export const MAX_BODY = 1 << 20\nexport const MAX_HEADERS = 64\n`, after: `export const MAX_BODY = 4 << 20\nexport const MAX_HEADERS = 64\nexport const MAX_URL = 8_192\n` },
  { path: 'src/session/cookie.ts', before: `import { serialize } from './serialize.ts'

const WEEK_S = 7 * 24 * 3600

export function sessionCookie(id: string): string {
  return serialize('sid', id, { path: '/app', maxAge: WEEK_S, httpOnly: true })
}
`, after: `import { serialize } from './serialize.ts'

const WEEK_S = 7 * 24 * 3600

export function sessionCookie(id: string): string {
  return serialize('sid', id, { path: '/', maxAge: WEEK_S, httpOnly: true, sameSite: 'lax' })
}
` },
])

export const DOC_FILES = changed([
  { path: 'guides/webhooks.md', after: `# Webhooks

We call your URL when something happens to an order.

## Events

| Event | Sent when |
| --- | --- |
| \`order.paid\` | The charge went through |
| \`order.refunded\` | Money went back to the card |

## Checking the signature

Every call carries an \`X-Acme-Signature\` header.
` },
  { path: 'guides/archive/hooks-v1.md', old: 'guides/hooks-v1.md', before: '# Hooks, version 1\n\nThis version ended in June.\n', after: '# Hooks, version 1\n\nThis version ended in June.\n' },
  { path: 'guides/hooks-draft.md', before: '# Hooks\n\nTo do: write this page.\n' },
  { path: 'images/webhook-flow.png', binary: true },
  { path: 'sidebar.json', before: `{
  "guides": ["start", "auth", "hooks-v1"],
  "api": ["orders", "refunds"]
}
`, after: `{
  "guides": ["start", "auth", "webhooks"],
  "api": ["orders", "refunds"]
}
` },
])
