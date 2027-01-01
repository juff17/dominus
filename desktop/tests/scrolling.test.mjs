import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { VIEWS } from './features.mjs'
import { launch, until } from './harness.mjs'

const SCROLLERS = `[...document.querySelectorAll('*')].filter(el => {
  const s = getComputedStyle(el)
  const isLong = /auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight
  const isWide = /auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth
  return (isLong || isWide) && el.clientHeight > 0 && el.checkVisibility()
})`

let t
let cdp
let layers = []

before(async () => {
  t = await launch()
  await t.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setMinimumSize(1, 1)
    win.setSize(1100, 560)
  })
  await t.d.call('POST', '/v1/tickets/refresh')
  cdp = await t.page.context().newCDPSession(t.page)
  cdp.on('LayerTree.layerTreeDidChange', e => {
    layers = e.layers ?? []
  })
  await cdp.send('DOM.enable')
  await cdp.send('LayerTree.enable')
})

after(() => t?.close())

beforeEach(() => t.escape())

async function reasonsByNode() {
  const found = new Map()
  const said = await Promise.allSettled(layers.map(async ({ layerId, backendNodeId }) => ({ backendNodeId, ids: (await cdp.send('LayerTree.compositingReasons', { layerId })).compositingReasonIds })))
  for (const { value } of said) if (value) found.set(value.backendNodeId, [...(found.get(value.backendNodeId) ?? []), ...value.ids])
  return found
}

async function scrollers() {
  const { result } = await cdp.send('Runtime.evaluate', { expression: SCROLLERS })
  const { result: items } = await cdp.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true })
  const nodes = await Promise.all(items.filter(p => /^\d+$/.test(p.name)).map(p => cdp.send('DOM.describeNode', { objectId: p.value.objectId })))
  return nodes.map(({ node }) => ({ id: node.backendNodeId, name: node.attributes[node.attributes.indexOf('class') + 1] }))
}

const waiting = async () => {
  const reasons = await reasonsByNode()
  return (await scrollers()).filter(s => !reasons.get(s.id)?.includes('OverflowScrolling')).map(s => s.name)
}

for (const view of ['hub', 'board-list', 'monitors-prs', 'approvals', 'tickets', 'automations', 'settings', 'new-agent']) {
  test(`${view}: every list scrolls without waiting for the page to be drawn again`, async () => {
    await VIEWS.get(view)(t)
    await until('something to scroll', async () => (await scrollers()).length > 0)
    let left = []
    const isEachOnItsOwn = async () => {
      left = await waiting()
      return !left.length
    }
    await until('a layer for each list', isEachOnItsOwn, 5000).catch(err => assert.fail(`${left.join(', ')}: ${err.message}`))
  })
}

test('a dialog does not blur the window behind it, which costs most of a frame on every scroll', async () => {
  await VIEWS.get('new-agent')(t)
  await t.page.locator('.scrim').first().waitFor()
  await t.painted()
  const reasons = [...(await reasonsByNode()).values()].flat()
  assert.ok(reasons.includes('OverflowScrolling'))
  assert.equal(reasons.includes('BackdropFilter'), false)
})
