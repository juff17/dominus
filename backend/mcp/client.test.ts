import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { type ServerResponse, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { Unreachable, mcpApi } from './client.ts'

const PROPOSALS = '/v1/proposals'
const JIRA = { kind: 'jira', ticket: 'ENG-412', body: 'Done' }

async function slowServer(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-client-'))
  const sock = join(dir, 'api.sock')
  const tokenFile = join(dir, 'token')
  writeFileSync(tokenFile, 'made-up\n')
  const asked: { key: string | undefined; res: ServerResponse }[] = []
  const server = createServer((req, res) => {
    req.resume()
    asked.push({ key: req.headers['idempotency-key'] as string | undefined, res })
  })
  await new Promise<void>(r => server.listen(sock, r))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const nth = async (n: number): Promise<{ key: string | undefined; res: ServerResponse }> => {
    while (asked.length < n) await new Promise(r => setTimeout(r, 5))
    return asked[n - 1]
  }
  const answer = async (n: number, status = 201) => {
    const { res } = await nth(n)
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: `p-${n}` }))
  }
  const api = (caller = 77, proposeMs?: number) => mcpApi(caller, sock, tokenFile, async () => true, proposeMs)
  return { api, answer, keyOf: async (n: number) => (await nth(n)).key }
}

test('a proposal with no answer in its time ends the call, and the same one again asks for that answer instead of a second proposal', async t => {
  const s = await slowServer(t)
  await assert.rejects(s.api(77, 60).call('POST', PROPOSALS, JIRA), (err: Error) => err instanceof Unreachable && /may still be made/.test(err.message))
  const again = s.api().call('POST', PROPOSALS, JIRA)
  const other = s.api().call('POST', PROPOSALS, { ...JIRA, body: 'Something else' })
  const another = s.api(78).call('POST', PROPOSALS, JIRA)
  const keys = [await s.keyOf(1), await s.keyOf(2), await s.keyOf(3), await s.keyOf(4)]
  assert.ok(keys[0])
  assert.equal(keys[1], keys[0])
  assert.equal(new Set(keys).size, 3)
  await Promise.all([2, 3, 4].map(n => s.answer(n)))
  assert.deepEqual((await Promise.all([again, other, another])).map(r => r.status), [201, 201, 201])
})

test('once it was answered, also with a refusal, the same proposal is a new one', async t => {
  const s = await slowServer(t)
  const made = async (n: number, status: number): Promise<number> => {
    const asked = s.api(79).call('POST', PROPOSALS, JIRA)
    await s.answer(n, status)
    return (await asked).status
  }
  assert.deepEqual([await made(1, 201), await made(2, 422), await made(3, 201)], [201, 422, 201])
  assert.equal(new Set([await s.keyOf(1), await s.keyOf(2), await s.keyOf(3)]).size, 3)
})

test('other calls carry no key', async t => {
  const s = await slowServer(t)
  const asked = s.api().call('POST', '/v1/notes', { title: 'x' })
  await s.answer(1)
  await asked
  assert.equal(await s.keyOf(1), undefined)
})
