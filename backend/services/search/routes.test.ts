import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { History, Past } from '../../agents/history.ts'
import type { Snapshot } from '../../daemon/snapshot.ts'
import type { Module } from '../../server/module.ts'

const root = mkdtempSync(join(tmpdir(), 'search-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { joined } = await import('../../server/module.ts')
const { logger } = await import('../../core/log.ts')
const { createHub } = await import('../../daemon/context.ts')
const { searchRoutes } = await import('./routes.ts')
const { SEARCH_API } = await import('./api.ts')

const CHATS = 300

function pastChats(claudeDir: string): Past[] {
  const dir = join(claudeDir, 'projects', '-r-payments')
  mkdirSync(dir, { recursive: true })
  return Array.from({ length: CHATS }, (_, n) => {
    const id = `s-${n}`
    const text = n === CHATS - 1 ? 'the pomelo is last' : 'refunds'
    writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`)
    return { id, jobId: '', title: id, repo: 'payments', worktree: '', branch: '', ticket: '', cwd: '/r/payments', prompt: '', startedAt: 1, endedAt: 1, how: 'finished', kind: 'agent', role: null, hasFolder: true }
  })
}

function searching(name: string) {
  const claudeDir = join(root, name)
  const chats = pastChats(claudeDir)
  const modules: Module[] = []
  const ctx = createHub({ log: logger('dominusd'), apis: [SEARCH_API], sendsChanges: () => true, modules: () => modules, snapshot: () => ({ at: 1, agents: [] }) as unknown as Snapshot })
  let ahead = 0
  const past: Pick<History, 'list' | 'readAhead' | 'version'> = { list: () => chats, readAhead: async () => void ahead++, version: () => 'v1' }
  const file = join(root, `${name}.db`)
  const part = searchRoutes(ctx, past, claudeDir, file, 0)
  modules.push(joined(part))
  const [route] = part.routes
  assert.ok(route)
  const search = async () => {
    const reply = await route.handler({ method: 'GET', path: '/v1/search', query: new URLSearchParams({ q: 'pomelo' }), params: {}, headers: {} as IncomingMessage['headers'], body: async () => ({}), raw: async () => Buffer.alloc(0), scopes: new Set(), caller: null })
    assert.ok('json' in reply)
    const { chats: found, isReading } = reply.json as { chats: { id: string }[]; isReading: boolean }
    return { ids: found.map(c => c.id), isReading }
  }
  const setAgents = () => ctx.setState({ at: 1, agents: [] } as unknown as Parameters<typeof ctx.setState>[0])
  let onStale = () => {}
  ctx.subscribe({ send: (_, data) => (data as { reads?: string[] }).reads?.includes('/v1/search') && onStale(), close: () => {} }, { takesChanges: true })
  const told = () =>
    new Promise<void>(resolve => {
      onStale = resolve
    })
  return { file, part, search, setAgents, told, ahead: () => ahead }
}

test('chats are read ahead once the agents are known, so the first search finds them all', { timeout: 20_000 }, async () => {
  const { part, search, setAgents, told, ahead } = searching('ahead')
  const [job] = part.jobs ?? []
  assert.ok(job)
  job.run()
  assert.equal(ahead(), 0, 'nothing is read before the agents are known')
  setAgents()
  const readAll = told()
  job.run()
  await readAll
  assert.deepEqual((await search()).ids, [`s-${CHATS - 1}`])
})

test('a damaged index is thrown away when chats are read ahead, and all of them are read again', { timeout: 20_000 }, async () => {
  const { file, part, search, setAgents, told } = searching('damaged')
  writeFileSync(file, 'not a database, but long enough to be read as one'.repeat(200))
  const [job] = part.jobs ?? []
  assert.ok(job)
  setAgents()
  const readAll = told()
  job.run()
  await readAll
  assert.deepEqual((await search()).ids, [`s-${CHATS - 1}`])
})

test('while old chats are still being read the answer says so, and a new version tells the app when they are all in', async () => {
  const { search, setAgents, told } = searching('claude')
  assert.deepEqual(await search(), { ids: [], isReading: false }, 'nothing is read before the agents are known')
  setAgents()
  const readAll = told()
  assert.deepEqual(await search(), { ids: [], isReading: true })
  await readAll
  assert.deepEqual(await search().then(r => r.ids), [`s-${CHATS - 1}`])
})
