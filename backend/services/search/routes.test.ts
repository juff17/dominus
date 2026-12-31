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

test('while old chats are still being read the answer says so, and a new version tells the app when they are all in', async () => {
  const claudeDir = join(root, 'claude')
  const chats = pastChats(claudeDir)
  const modules: Module[] = []
  const ctx = createHub({ log: logger('dominusd'), apis: [SEARCH_API], sendsChanges: () => true, modules: () => modules, snapshot: () => ({ at: 1, agents: [] }) as unknown as Snapshot })
  const past: Pick<History, 'list' | 'version'> = { list: () => chats, version: () => 'v1' }
  const part = searchRoutes(ctx, past, claudeDir, join(root, 'chats.db'), 0)
  modules.push(joined(part))
  const [route] = part.routes
  assert.ok(route)
  const search = async () => {
    const reply = await route.handler({ method: 'GET', path: '/v1/search', query: new URLSearchParams({ q: 'pomelo' }), params: {}, headers: {} as IncomingMessage['headers'], body: async () => ({}), raw: async () => Buffer.alloc(0), scopes: new Set(), caller: null })
    assert.ok('json' in reply)
    const { chats: found, isReading } = reply.json as { chats: { id: string }[]; isReading: boolean }
    return { ids: found.map(c => c.id), isReading }
  }
  assert.deepEqual(await search(), { ids: [], isReading: false }, 'nothing is read before the agents are known')
  ctx.setState({ at: 1, agents: [] } as unknown as Parameters<typeof ctx.setState>[0])
  let onStale = () => {}
  ctx.subscribe({ send: (_, data) => (data as { reads?: string[] }).reads?.includes('/v1/search') && onStale(), close: () => {} }, { takesChanges: true })
  const readAll = new Promise<void>(resolve => {
    onStale = resolve
  })
  assert.deepEqual(await search(), { ids: [], isReading: true })
  await readAll
  assert.deepEqual(await search().then(r => r.ids), [`s-${CHATS - 1}`])
})
