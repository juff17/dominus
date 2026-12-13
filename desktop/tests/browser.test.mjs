import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let w
let d
let page
let shot
let nav
let t

before(async () => {
  t = await launch()
  ;({ w, d, page, shot, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function fakeChromium(sent) {
  return () => {
    const onMessage = []
    const onExit = []
    const emit = msg => setImmediate(() => onMessage.forEach(fn => fn(JSON.stringify(msg))))
    return {
      pid: 1,
      send: text => {
        const m = JSON.parse(text)
        sent.push(m)
        const result =
          m.method === 'Target.getTargets'
            ? { targetInfos: [{ targetId: 'P1', type: 'page', url: 'http://localhost:3000/login', title: 'Login' }] }
            : m.method === 'Target.attachToTarget'
              ? { sessionId: 'view-1' }
              : m.method === 'Browser.getVersion'
                ? { product: 'Fake/1' }
                : {}
        emit({ id: m.id, result })
        if (m.method === 'Page.startScreencast') emit({ method: 'Page.screencastFrame', sessionId: m.sessionId, params: { data: PNG, sessionId: 1, metadata: { deviceWidth: 1280, deviceHeight: 800 } } })
      },
      onMessage: fn => void onMessage.push(fn),
      onExit: fn => void onExit.push(fn),
      kill: () => setImmediate(() => onExit.forEach(fn => fn(null, ''))),
    }
  }
}

test('the Browser tab shows the session browser live, and a click there reaches the page', async () => {
  const { startHost } = await import('../../backend/browser/host.ts')
  const { framed } = await import('../../backend/browser/ws.ts')
  const { request } = await import('node:http')
  const agent = (await d.get('/v1/agents')).body.agents.find(a => a.id === 's-perm')
  const sent = []
  const host = await startHost({ id: 'cccccccccccccccc', caller: agent.pid, sockets: join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'browsers'), profiles: join(w.root, 'browser-profiles'), findExe: () => '/fake/chrome', launch: fakeChromium(sent) })
  const playwright = await new Promise((resolve, reject) => {
    const req = request({ socketPath: host.socket, path: '/cdp', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') } })
    req.on('upgrade', (_res, sock, head) => resolve(framed(sock, head, false)))
    req.on('error', reject)
    req.end()
  })
  try {
    await nav('board')
    await page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
    await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
    const tab = page.getByRole('tab', { name: 'Browser', exact: true })
    await until('the Browser tab on', async () => !(await tab.isDisabled()), 20000)
    await tab.click()
    const frame = page.getByRole('img', { name: /The agent's browser/ })
    await frame.waitFor()
    const surface = page.getByRole('button', { name: /The agent's browser/ })
    assert.match(await page.locator('.browser-url').innerText(), /localhost:3000\/login/)
    await shot('session-browser')
    await surface.waitFor()
    const box = await frame.boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await until('the click in the page', async () => sent.some(m => m.method === 'Input.dispatchMouseEvent' && m.params.type === 'mousePressed' && m.sessionId === 'view-1'))
    await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
    await until('the screencast stopped', async () => sent.some(m => m.method === 'Page.stopScreencast'))
  } finally {
    playwright.close()
    await host.close()
  }
})
