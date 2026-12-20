import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const ROOT = mkdtempSync(join(tmpdir(), 'mcp-headers-'))
after(() => rmSync(ROOT, { recursive: true, force: true }))
process.env.AGENT_HUB_LOG_DIR = join(ROOT, 'logs')
process.env.DOMINUS_API_SOCKET = join(ROOT, 'api.sock')
process.env.DOMINUS_MCP_TOKEN_FILE = join(ROOT, 'mcp.token')
const { tokenOf } = await import('./mcp-headers.ts')

const { listening, socketsBlocked }: { listening(server: Server, path: string): Promise<void>; socketsBlocked(): Promise<string | false> } = await import(new URL('../../../tests/harness.mjs', import.meta.url).href)

test('with a dominusd that never answers, the header script gives up inside Claude Code’s 10 second limit', { skip: await socketsBlocked() }, async () => {
  const server = createServer(() => {})
  await listening(server, join(ROOT, 'api.sock'))
  const hangs = (_sock: string, waitMs: number): Promise<boolean> => sleep(waitMs).then(() => true)
  const started = Date.now()
  try {
    await assert.rejects(tokenOf(process.pid, hangs))
    assert.ok(Date.now() - started < 10_000, 'The header script must finish inside Claude Code’s 10 second limit, so each try gets only the time left before 8 s.')
  } finally {
    server.closeAllConnections()
    await new Promise(r => server.close(r))
  }
})
