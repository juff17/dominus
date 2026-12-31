import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BOUND_ROUTES, type Minted, type MintedStore, fileStore, readMinted, tokens } from './auth.ts'

const memory = (): MintedStore & { kept: Minted[] } => {
  const s = {
    kept: [] as Minted[],
    load: () => s.kept.map(t => ({ ...t, scopes: [...t.scopes] })),
    save: (list: readonly Minted[]) => void (s.kept = list.map(t => ({ ...t }))),
  }
  return s
}

test('a minted token lasts across a restart until it is revoked; yours is new each start', () => {
  const store = memory()
  let yours = ''
  const first = tokens(t => void (yours = t), store, () => {})
  const all = first.scopesOf(`Bearer ${yours}`)
  assert.ok(all?.has('spawn') && all.has('approve') && all.has('propose'))
  assert.equal(first.grantOf(`Bearer ${yours}`)?.isCallerBound, false)
  const mcp = first.mint(['read', 'act'], 'mcp')
  assert.ok(!JSON.stringify(store.kept).includes(mcp), 'only its hash is kept')
  const oldYours = yours
  const second = tokens(t => void (yours = t), store, () => {})
  assert.deepEqual([...(second.scopesOf(`Bearer ${mcp}`) ?? [])], ['read', 'act'])
  assert.equal(second.scopesOf(`Bearer ${oldYours}`), null)
  assert.deepEqual(second.list().map(t => t.name), ['mcp'])
  const again = second.mint(['read'], 'mcp')
  assert.equal(second.scopesOf(`Bearer ${mcp}`), null)
  assert.deepEqual([...(second.scopesOf(`Bearer ${again}`) ?? [])], ['read'])
  assert.equal(second.revoke('mcp'), true)
  assert.equal(second.scopesOf(`Bearer ${again}`), null)
  assert.equal(second.revoke('mcp'), false)
  assert.deepEqual(store.kept, [])
})

test('an entry written into the file by hand gets read and act at most', () => {
  const hash = 'a'.repeat(64)
  assert.deepEqual(readMinted({ tokens: [{ hash, name: 'sly', scopes: ['approve', 'admin', 'spawn', 'act'], at: 1 }] }), [{ hash, name: 'sly', scopes: ['act'], at: 1 }])
  assert.deepEqual(readMinted({ tokens: [{ hash, name: 'none', scopes: ['approve'] }, { hash: 'short', name: 'x', scopes: ['read'] }] }), [])
  assert.deepEqual(readMinted('nope'), [])
})

test('a token that could not be saved is not handed out', () => {
  const store = memory()
  store.save = () => {
    throw new Error('disk full')
  }
  const t = tokens(() => {}, store, () => {})
  assert.throws(() => t.mint(['read'], 'x'), /disk full/)
  assert.deepEqual(t.list(), [])
})

test("the MCP server's token is new each start, holds read, act and propose, and is bound to a caller", () => {
  let mcp = ''
  const first = tokens(() => {}, memory(), t => void (mcp = t))
  const grant = first.grantOf(`Bearer ${mcp}`)
  assert.deepEqual([...(grant?.scopes ?? [])], ['read', 'act', 'propose'])
  assert.equal(grant?.isCallerBound, true)
  const was = mcp
  tokens(() => {}, memory(), t => void (mcp = t))
  assert.notEqual(mcp, was)
  assert.deepEqual(first.list(), [])
})

test('a caller-bound token reaches no route that answers, spawns, approves another way, or acts on the desktop', () => {
  const bad = [...BOUND_ROUTES].filter(r => /\/(answer|approve|reject|go|terminal|transcript|close|restart|stop|run|proposal-records|tokens|settings\/)/.test(r) || r.startsWith('DELETE /v1/proposals/'))
  assert.deepEqual(bad, [])
})

test('a damaged token file is kept aside when the next token is minted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minted-'))
  const path = join(dir, 'api-tokens.json')
  try {
    writeFileSync(path, '{"tokens":[')
    tokens(() => {}, fileStore(path), () => {}).mint(['read'], 'phone')
    assert.deepEqual(fileStore(path).load().map(t => t.name), ['phone'])
    assert.deepEqual(readdirSync(dir).filter(f => f.includes('.broken-')).map(f => readFileSync(join(dir, f), 'utf8')), ['{"tokens":['])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
