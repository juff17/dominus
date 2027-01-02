import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mainRoute, popAddress, popHash, popOfHash, routeHash, routeOfHash } from './popaddress.ts'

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

test('an address survives the trip through a window’s hash', () => {
  for (const a of [{ kind: 'agent', id: 'a:%3', tab: 'changes' }, { kind: 'agent', id: 's-1' }, { kind: 'page', page: 'hub' }] as const) assert.deepEqual(popOfHash(`#${popHash(a)}`), a)
  for (const hash of ['', '#board', '#pop', '#pop/page/settings', '#pop/agent/%E0%A4%A', '#pop/agent/s-1/nope', '#go/x']) assert.equal(popOfHash(hash), null, hash)
})

test('a route for the main window keeps only known text fields', () => {
  assert.deepEqual(mainRoute({ screen: 'session', agentId: 's-1', tab: 'changes', id: 7, isReturn: true }), { screen: 'session', agentId: 's-1', tab: 'changes' })
  assert.deepEqual(mainRoute({ screen: 'settings', id: 'x'.repeat(1001) }), { screen: 'settings' })
  assert.deepEqual(mainRoute({ screen: 'session', agentId: 's-1', isPast: true }), { screen: 'session', agentId: 's-1', isPast: true })
  assert.deepEqual(mainRoute({ screen: 'session', agentId: 's-1', isPast: 'yes' }), { screen: 'session', agentId: 's-1' })
  for (const raw of [null, 'board', {}, { screen: 'nope' }, { screen: '__proto__' }]) assert.equal(mainRoute(raw), null)
  const route = { screen: 'approvals', id: 'p/1 %é' } as const
  assert.deepEqual(routeOfHash(`#${routeHash(route)}`), route)
  for (const hash of ['', '#board', '#go/', '#go/%7B', '#go/%E0']) assert.equal(routeOfHash(hash), null, hash)
})
