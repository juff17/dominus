import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { changedRepo } from './changed-repo.mjs'
import { VIEWS } from './features.mjs'
import { draftWriter, launch, until } from './harness.mjs'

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
  t = await launch({ prepare: w => changedRepo(join(w.root, 'projects', 'api')) })
  await t.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setMinimumSize(1, 1)
    win.setSize(1100, 560)
  })
  await t.d.call('POST', '/v1/tickets/refresh')
  await until('the sprint board', async () => (await t.d.get('/v1/tickets')).body.tickets?.length > 0)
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

const LISTS = {
  hub: 'hub-scroll',
  'board-list': 'queue',
  'monitors-prs': 'prs-table',
  approvals: 'ap-body',
  tickets: 'ticket-board',
  'tickets-open': 'ticket-side',
  automations: 'auto-panel',
  settings: 'setting-main',
  'new-agent': 'agent-form',
  'session-changes': 'cd-list',
}

async function eachOnItsOwn(list) {
  await until(`${list} to have more than fits`, async () => (await scrollers()).some(s => s.name.split(' ').includes(list)))
  let left = []
  const isEach = async () => {
    left = await waiting()
    return !left.length
  }
  await until('a layer for each list', isEach, 5000).catch(err => assert.fail(`${left.join(', ')}: ${err.message}`))
}

for (const [view, list] of Object.entries(LISTS)) {
  test(`${view}: every list scrolls without waiting for the page to be drawn again`, async () => {
    await VIEWS.get(view)(t)
    await eachOnItsOwn(list)
  })
}

test('a ticket draft scrolls by itself, over a window that is dimmed but not blurred', async () => {
  const { w, d, page } = t
  const { id } = (await d.call('POST', '/v1/tickets/drafts', { ask: 'Show how long a gate waited' })).body
  const write = await draftWriter(w, d, id)
  await write(0, '[api] Show the wait', Array.from({ length: 30 }, (_, i) => `## Part ${i + 1}\n\nShow how long it waited.`).join('\n\n'))
  await t.nav('tickets')
  await page.getByRole('tab', { name: /Drafts/ }).click()
  await page.locator(`[data-draft="${id}"]`).click()
  await eachOnItsOwn('draft-pane')
  assert.equal(await page.locator('.scrim').evaluate(el => getComputedStyle(el).backdropFilter), 'none')
})
