import assert from 'node:assert/strict'
import { test } from 'node:test'
import { popAddress, popHash } from './popaddress.ts'

const hashOf = (raw: unknown) => {
  const a = popAddress(raw)
  return a && popHash(a)
}

test('a session, one of its tabs and a page each have their own address', () => {
  assert.equal(hashOf({ kind: 'agent', id: 's-1' }), 'pop/agent/s-1')
  assert.equal(hashOf({ kind: 'agent', id: 's-1', tab: 'changes' }), 'pop/agent/s-1/changes')
  assert.equal(hashOf({ kind: 'agent', id: 'a:%3' }), 'pop/agent/a%3A%253')
  assert.equal(hashOf({ kind: 'page', page: 'hub' }), 'pop/page/hub')
})

test('anything outside the fixed list is refused', () => {
  const bad = [
    null,
    'agent/s-1',
    {},
    { kind: 'file', id: '/etc/passwd' },
    { kind: 'agent' },
    { kind: 'agent', id: '' },
    { kind: 'agent', id: 7 },
    { kind: 'agent', id: '../x' },
    { kind: 'agent', id: 'a b' },
    { kind: 'agent', id: 's-1\n' },
    { kind: 'agent', id: 'x'.repeat(201) },
    { kind: 'agent', id: 's-1', tab: 'settings' },
    { kind: 'agent', id: 's-1', tab: 'toString' },
    { kind: 'page', page: 'settings' },
    { kind: 'page', page: 'automations' },
    { kind: 'page', page: '__proto__' },
    { kind: 'page' },
  ]
  for (const raw of bad) assert.equal(popAddress(raw), null, JSON.stringify(raw))
})

test('only the known fields are kept', () => {
  assert.deepEqual(popAddress({ kind: 'agent', id: 's-1', page: 'hub', extra: 1 }), { kind: 'agent', id: 's-1' })
})
