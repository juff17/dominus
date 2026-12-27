import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { PAGES } from '../../../backend/settings/pages.ts'
import { PopKind, PopTab, mainRoute, popAddress, popHash, popOfHash, routeHash, routeOfHash } from './popaddress.ts'

const id = fc.string({ unit: fc.constantFrom('a', 'Z', '1', '_', '.', ':', '%', '@', '+', '-'), minLength: 1, maxLength: 12 })
const tab = fc.constantFrom(...Object.values(PopTab))
const page = fc.constantFrom(...PAGES.map(p => p.id))
const address = fc.oneof(fc.record({ kind: fc.constant(PopKind.Agent), id, tab }, { requiredKeys: ['kind', 'id'] }), fc.record({ kind: fc.constant(PopKind.Page), page }))
const anyText = fc.string({ unit: 'binary' })
const route = fc.record({ screen: fc.oneof(page, fc.constant('settings')), agentId: anyText, tab: anyText, id: anyText }, { requiredKeys: ['screen'] })

holds('a popped-out window opens the address it was made for', fc.property(address, raw => {
  const a = popAddress(raw)
  if (a) assert.deepEqual(popOfHash(`#${popHash(a)}`), a)
  else assert.equal(raw.kind, PopKind.Page)
}))

holds('a link to a screen opens that screen, with any text in it', fc.property(route, raw => {
  const r = mainRoute(raw)
  assert.ok(r)
  assert.deepEqual(routeOfHash(`#${routeHash(r)}`), r)
}))

const broken = fc.tuple(fc.constantFrom('', 'go/', 'pop/agent/', 'pop/page/'), fc.string()).map(parts => parts.join(''))

holds('an address with any text in it is read without throwing', fc.property(broken, hash => {
  popOfHash(hash)
  routeOfHash(hash)
}))
