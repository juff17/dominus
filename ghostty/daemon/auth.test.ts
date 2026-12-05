import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Minted, type MintedStore, readMinted, tokens } from './auth.ts'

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
  const first = tokens(t => void (yours = t), store)
  const all = first.scopesOf(`Bearer ${yours}`)
  assert.ok(all?.has('spawn') && all.has('approve'))
  const mcp = first.mint(['read', 'act'], 'mcp')
  assert.ok(!JSON.stringify(store.kept).includes(mcp), 'only its hash is kept')
  const oldYours = yours
  const second = tokens(t => void (yours = t), store)
  assert.deepEqual([...(second.scopesOf(`Bearer ${mcp}`) ?? [])], ['read', 'act'])
  assert.equal(second.scopesOf(`Bearer ${oldYours}`), null)
  assert.deepEqual(second.list().map(t => t.name), ['mcp'])
  // Minting the name again replaces its token.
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
  const t = tokens(() => {}, store)
  assert.throws(() => t.mint(['read'], 'x'), /disk full/)
  assert.deepEqual(t.list(), [])
})
