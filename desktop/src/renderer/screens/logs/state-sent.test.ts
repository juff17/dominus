import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mainRoute } from '../../../main/popaddress.ts'
import { STORE_WORKER } from '../../../../../tests/fixtures/names.ts'

const PATH = STORE_WORKER.split('/')
const LINE = { kind: 'line', at: 1_700_000_000_000, ref: 'L0abc12' } as const

test('a popped-out Hub sends the service and the line to the main window, which shows them and nothing it can’t check', async () => {
  const sent: unknown[] = []
  Object.assign(globalThis, { location: { hash: '#pop/page/hub' }, window: { dominus: { win: { showMain: (route: unknown) => void sent.push(route) } } }, localStorage: { getItem: () => null } })
  const { liveNow, openLogs, showSent } = await import('./state.ts')
  openLogs(PATH, LINE)
  assert.deepEqual(liveNow().paths, [[]], 'the pop-out keeps its own view')
  const route = mainRoute(sent[0])
  assert.ok(route)
  showSent(route)
  assert.deepEqual([liveNow().paths, liveNow().target, liveNow().targetAt], [[PATH], LINE.ref, LINE.at])

  openLogs(PATH.slice(0, 2))
  const whole = mainRoute(sent[1])
  assert.ok(whole)
  showSent(whole)
  assert.deepEqual([liveNow().paths, liveNow().target], [[PATH.slice(0, 2)], null])

  const was = liveNow()
  for (const id of [undefined, '', 'w-1', '{}', '[]', '[[]]', '[[7]]', '["prod-1"]', JSON.stringify([Array(7).fill('x')])]) showSent({ screen: 'logs', tab: 'live', id })
  showSent({ screen: 'logs', tab: 'watchers', id: JSON.stringify([PATH]) })
  assert.equal(liveNow(), was)
  showSent({ screen: 'logs', tab: 'live', id: JSON.stringify([PATH, { ...LINE, ref: '<b>' }]) })
  assert.deepEqual([liveNow().paths, liveNow().target], [[PATH], null], 'a line it can’t check is dropped')
})
