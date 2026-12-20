import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { changesOf, fileDiffOf } from '../../../backend/services/changes.ts'
import { gitAsync } from '../../../backend/services/diff.ts'
import { OUT } from '../paths.mjs'

const ROOT = join(OUT, 'changes-fixture'), REPO = join(ROOT, 'api')
const NOW = Date.parse('2026-12-19T15:04:00-05:00')
const env = at => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@acme.dev', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@acme.dev', GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() })
const git = (at, ...a) => execFileSync('git', ['-C', REPO, ...a], { env: env(at), encoding: 'utf8' })
const put = (p, text) => { const f = join(REPO, p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text) }
const commit = (minsAgo, msg) => { const at = NOW - minsAgo * 60_000; git(at, 'add', '-A'); git(at, 'commit', '-q', '-m', msg) }
const crc = b => { let c, n = 0xffffffff; for (const x of b) { c = (n ^ x) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; n = (n >>> 8) ^ c } return (n ^ 0xffffffff) >>> 0 }
const png = w => { const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const b = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([l, b, c]) }; const h = Buffer.alloc(13); h.writeUInt32BE(w, 0); h.writeUInt32BE(w, 4); h[8] = 8; h[9] = 0; return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', deflateSync(Buffer.alloc((w + 1) * w, w))), chunk('IEND', Buffer.alloc(0))]) }

rmSync(REPO, { recursive: true, force: true })

const deliver = `import { createHmac } from 'node:crypto'
import { db } from '../db/client.ts'
import { logger } from '../log.ts'
import type { Endpoint, WebhookEvent } from './types.ts'

const log = logger('webhooks')
const TIMEOUT_MS = 5000

export type Delivery = { id: string; endpoint: Endpoint; event: WebhookEvent }

export function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex')
}

export function headersFor(body: string, endpoint: Endpoint): Record<string, string> {
  return {
    'content-type': 'application/json',
    'user-agent': 'acme-webhooks/1',
    'x-acme-signature': sign(body, endpoint.secret),
  }
}

async function post(url: string, body: string, headers: Record<string, string>): Promise<Response> {
  return fetch(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
}

export async function endpointsFor(event: WebhookEvent): Promise<Endpoint[]> {
  const rows = await db.endpoint.findMany({ where: { accountId: event.accountId, isEnabled: true } })
  return rows.filter(row => row.events.includes(event.type))
}

export function bodyOf(event: WebhookEvent): string {
  return JSON.stringify({ id: event.id, type: event.type, createdAt: event.createdAt, data: event.data })
}

export async function deliver({ id, endpoint, event }: Delivery): Promise<void> {
  const body = bodyOf(event)
  const response = await post(endpoint.url, body, headersFor(body, endpoint))
  if (!response.ok) {
    log.error('webhook failed', { id, status: response.status })
    await db.delivery.update({ where: { id }, data: { state: 'failed' } })
    return
  }
  await db.delivery.update({ where: { id }, data: { state: 'sent' } })
}

export async function deliverAll(event: WebhookEvent): Promise<void> {
  for (const endpoint of await endpointsFor(event)) {
    const { id } = await db.delivery.create({ data: { endpointId: endpoint.id, eventId: event.id } })
    await deliver({ id, endpoint, event })
  }
}
`
const deliver2 = deliver
  .replace(`import { logger } from '../log.ts'\n`, `import { queue } from '../jobs/queue.ts'\nimport { logger } from '../log.ts'\nimport { MAX_ATTEMPTS, backoffMs, isRetryable } from './backoff.ts'\n`)
  .replace('const TIMEOUT_MS = 5000', 'const TIMEOUT_MS = 10_000')
  .replace(`event: WebhookEvent }\n\nexport function sign`, `event: WebhookEvent; attempt: number }\n\nexport function sign`)
  .replace(deliver.slice(deliver.indexOf('export async function deliver('), deliver.indexOf('export async function deliverAll')), `export async function deliver({ id, endpoint, event, attempt }: Delivery): Promise<void> {
  const body = bodyOf(event)
  const status = await post(endpoint.url, body, headersFor(body, endpoint)).then(
    response => response.status,
    () => 0,
  )
  if (status >= 200 && status < 300) {
    await db.delivery.update({ where: { id }, data: { state: 'sent', attempts: attempt } })
    return
  }
  if (!isRetryable(status) || attempt >= MAX_ATTEMPTS) {
    log.error('webhook failed', { id, status, attempt })
    await db.delivery.update({ where: { id }, data: { state: 'failed', attempts: attempt } })
    return
  }
  const runAt = new Date(Date.now() + backoffMs(attempt))
  log.warn('webhook will retry', { id, status, attempt, runAt })
  await queue.add('webhook.deliver', { id, attempt: attempt + 1 }, { runAt })
}

`)
  .replace('await deliver({ id, endpoint, event })', 'await deliver({ id, endpoint, event, attempt: 1 })')
const backoff = `export const MAX_ATTEMPTS = 6
const FIRST_MS = 30_000
const LONGEST_MS = 6 * 3_600_000

export function backoffMs(attempt: number, random = Math.random): number {
  const wait = Math.min(LONGEST_MS, FIRST_MS * 4 ** (attempt - 1))
  return Math.round(wait * (0.8 + random() * 0.4))
}

export const isRetryable = (status: number): boolean => status === 0 || status === 408 || status === 429 || status >= 500
`
const queue = `import { db } from '../db/client.ts'

export type JobName = 'invoice.send' | 'report.build'

export const queue = {
  async add(name: JobName, data: object): Promise<void> {
    await db.job.create({ data: { name, data } })
  },

  async next(): Promise<{ id: string; name: JobName; data: object } | null> {
    return db.job.claimFirst({ where: { state: 'waiting' }, orderBy: { createdAt: 'asc' } })
  },

  async done(id: string): Promise<void> {
    await db.job.update({ where: { id }, data: { state: 'done' } })
  },

  async failed(id: string, why: string): Promise<void> {
    await db.job.update({ where: { id }, data: { state: 'failed', why } })
  },

  async waiting(name: JobName): Promise<number> {
    return db.job.count({ where: { name, state: 'waiting' } })
  },

  async drop(id: string): Promise<void> {
    await db.job.delete({ where: { id } })
  },
}
`
const queue2 = queue
  .replace(`'invoice.send' | 'report.build'`, `'invoice.send' | 'report.build' | 'webhook.deliver'`)
  .replace('async add(name: JobName, data: object): Promise<void> {\n    await db.job.create({ data: { name, data } })', 'async add(name: JobName, data: object, { runAt = new Date() }: { runAt?: Date } = {}): Promise<void> {\n    await db.job.create({ data: { name, data, runAt } })')
  .replace(`where: { state: 'waiting' }, orderBy: { createdAt: 'asc' }`, `where: { state: 'waiting', runAt: { lte: new Date() } }, orderBy: { runAt: 'asc' }`)
const notify = `import { request } from 'node:http'

export function notify(url: string, payload: object): void {
  const body = JSON.stringify(payload)
  const call = request(url, { method: 'POST' })
  call.on('error', () => {})
  call.end(body)
}

export function notifyAll(urls: string[], payload: object): void {
  for (const url of urls) notify(url, payload)
}
`
const test = `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deliver, sign } from '../../src/webhooks/deliver.ts'
import { endpoint, event, server } from '../helpers.ts'

test('signs the body with the endpoint secret', () => {
  assert.equal(sign('{}', 'shh').length, 64)
})

test('marks a delivery sent', async () => {
  const s = await server(200)
  await deliver({ id: 'd1', endpoint: endpoint(s.url), event: event() })
  assert.equal(s.calls.length, 1)
})
`
const test2 = test
  .replace(`event: event() })\n  assert.equal(s.calls.length, 1)\n})\n`, `event: event(), attempt: 1 })
  assert.equal(s.calls.length, 1)
})

test('queues another try after a 503', async () => {
  const s = await server(503)
  await deliver({ id: 'd2', endpoint: endpoint(s.url), event: event(), attempt: 1 })
  assert.deepEqual(await queued('webhook.deliver'), [{ id: 'd2', attempt: 2 }])
})

test('gives up after the last attempt', async () => {
  const s = await server(503)
  await deliver({ id: 'd3', endpoint: endpoint(s.url), event: event(), attempt: 6 })
  assert.deepEqual(await queued('webhook.deliver'), [])
})
`)
  .replace('endpoint, event, server }', 'endpoint, event, queued, server }')
const pkg = `{
  "name": "@acme/api",
  "version": "4.18.0",
  "type": "module",
  "scripts": {
    "dev": "node --watch src/main.ts",
    "test": "node --test",
    "worker": "node src/jobs/worker.ts"
  },
  "dependencies": {
    "fastify": "5.6.1",
    "zod": "4.1.5"
  }
}
`
put('src/webhooks/deliver.ts', deliver)
put('src/queue.ts', queue)
put('src/webhooks/notify.ts', notify)
put('src/webhooks/event-names.ts', `export const EVENT_NAMES = ['invoice.paid', 'invoice.failed', 'customer.created', 'customer.updated'] as const\n\nexport type EventName = (typeof EVENT_NAMES)[number]\n\nexport const isEventName = (v: string): v is EventName => (EVENT_NAMES as readonly string[]).includes(v)\n`)
put('test/webhooks/deliver.test.ts', test)
put('docs/retry-flow.png', png(64))
put('package.json', pkg)
execFileSync('git', ['init', '-q', '-b', 'main', REPO], { env: env(NOW) })
commit(60 * 30, 'Webhook endpoints')
git(NOW, 'checkout', '-q', '-b', 'ENG-431-retry-webhooks')
put('src/webhooks/backoff.ts', backoff)
commit(64, 'Work out the wait between webhook tries')
mkdirSync(join(REPO, 'src/jobs'), { recursive: true })
renameSync(join(REPO, 'src/queue.ts'), join(REPO, 'src/jobs/queue.ts'))
put('src/jobs/queue.ts', queue2)
put('db/migrations/0042_job_run_at.sql', `ALTER TABLE job ADD COLUMN run_at timestamptz NOT NULL DEFAULT now();\nALTER TABLE delivery ADD COLUMN attempts integer NOT NULL DEFAULT 0;\n\nCREATE INDEX job_waiting_run_at ON job (run_at) WHERE state = 'waiting';\n`)
commit(41, 'Let a job wait until its run time')
put('src/webhooks/deliver.ts', deliver2)
put('test/webhooks/deliver.test.ts', test2)
unlinkSync(join(REPO, 'src/webhooks/notify.ts'))
renameSync(join(REPO, 'src/webhooks/event-names.ts'), join(REPO, 'src/webhooks/events.ts'))
commit(19, 'Retry a webhook that timed out or got a 5xx')
put('docs/retry-flow.png', png(96))
put('docs/webhooks.md', `# Webhook retries\n\nA delivery that times out or gets a 5xx is tried again, up to 6 times.\nThe wait starts at 30 seconds and grows 4 times with each try, up to 6 hours.\n`)
const out = {}
const bases = { branch: {}, work: { base: 'work' } }
const strip = c => ({ ...c, root: '/home/dev/projects/api/.claude/worktrees/ENG-431-retry-webhooks' })
bases.commit = { base: (await changesOf(gitAsync, REPO)).commits[0].sha }
for (const [name, o] of Object.entries(bases)) {
  const c = strip(await changesOf(gitAsync, REPO, o))
  const diffs = {}
  for (const f of c.files) diffs[f.path] = { part: await fileDiffOf(gitAsync, REPO, f.path, o), full: await fileDiffOf(gitAsync, REPO, f.path, { ...o, full: true }) }
  out[name] = { changes: c, diffs }
}
writeFileSync(join(import.meta.dirname, 'sessions-changes-diffs.json'), JSON.stringify(out, null, 1))
for (const [k, v] of Object.entries(out)) console.log(k, v.changes.base, v.changes.counts, v.changes.files.map(f => `${f.status} ${f.path} +${f.add} -${f.del}${f.binary ? ' bin' : ''}${f.old ? ` <- ${f.old}` : ''}`), v.changes.commits)
