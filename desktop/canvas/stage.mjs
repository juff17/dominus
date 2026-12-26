import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOOK } from './browser.mjs'
import { CANVAS } from './paths.mjs'
import { NOW, PENDING, base, fail } from './world.mjs'

const BRIDGE = readFileSync(join(CANVAS, 'bridge.js'), 'utf8')
const PASTED = { status: 201, type: 'application/json', body: { path: '/home/dev/.cache/dominus/paste-1.png' } }
const never = () => new Promise(() => {})
const pattern = key => new RegExp(`^${key.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}$`)

function replyFor(replies, method, path) {
  const keys = [`${method} ${path}`, `${method} ${path.split('?')[0]}`]
  const exact = keys.find(k => k in replies)
  if (exact) return replies[exact]
  return Object.entries(replies).find(([key]) => key.includes('*') && keys.some(k => pattern(key).test(k)))?.[1]
}

function answers({ world, replies, fire, notes }) {
  const call = async (method, path, body) => {
    let reply = replyFor(replies, method, path)
    if (typeof reply === 'function') reply = await reply({ path, query: new URLSearchParams(path.split('?')[1] ?? ''), body, w: world })
    if (reply === PENDING) return never()
    if (reply !== undefined) return reply
    notes.add(`no reply for ${method} ${path}`)
    return fail(404, `No reply for ${method} ${path}`)
  }
  const upload = path => {
    const reply = replyFor(replies, 'UPLOAD', path) ?? PASTED
    return reply === PENDING ? never() : reply
  }
  const pty = (id, argv, cwd, cols, rows) => {
    const text = typeof world.pty === 'function' ? world.pty({ argv, cwd, cols, rows }) : world.pty
    if (text) setTimeout(() => void fire('ptyData', id, text.replace(/(?<!\r)\n/g, '\r\n')), 30)
    if (world.ptyExit !== undefined) setTimeout(() => void fire('ptyExit', id, world.ptyExit), 120)
  }
  const logs = (id, place) => {
    const events = (typeof world.logs === 'function' ? world.logs({ place }) : world.logs) ?? []
    events.forEach((event, i) => setTimeout(() => void fire('logs', id, event), 20 + 15 * i))
  }
  const take = (agentId, isShown) => {
    if (world.win.holders === null) setTimeout(() => void fire('holders', [{ agentId, win: world.win.me, isShown }]), 5)
  }
  const from = (bag, empty) => (name, ...args) => {
    const value = typeof bag[name] === 'function' ? bag[name](...args) : bag[name]
    return value === PENDING ? never() : (value ?? empty(name))
  }
  const win = from(world.win, name => (name === 'holders' || name === 'list' ? [] : undefined))
  return { call, upload, pty, logs, take, win, app: from(world.app, () => undefined), open: from(world.open, () => '') }
}

export async function openStage({ browser, url, def, board }) {
  const notes = new Set()
  const world = base()
  for (const part of [def, board.section, board]) part.world?.(world)
  const replies = { ...world.replies, ...def.replies, ...board.section.replies, ...board.replies }
  const [width, height] = board.size ?? def.size ?? [1440, 900]
  const context = await browser.newContext({ ...LOOK, viewport: { width, height } })
  const page = await context.newPage()
  await page.clock.setFixedTime(board.now ?? NOW)
  page.on('pageerror', e => notes.add(`page error: ${e.message}`))
  page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && notes.add(`console: ${m.text()}`))
  const fire = (kind, ...args) => page.evaluate(([k, a]) => window.__fire[k](...a), [kind, args]).catch(() => {})
  const t = {
    page,
    w: world,
    fire,
    event: (type, data) => fire('event', { type, data }),
    snapshot: next => fire('event', { type: 'snapshot', data: next ?? world.snapshot }),
    connection: isUp => fire('event', { type: 'connection', data: { isUp } }),
    reply: (key, value) => {
      replies[key] = value
    },
    settle: (ms = 250) => page.waitForTimeout(ms),
    nav: name => page.locator(`nav[aria-label=Dominus] [data-screen=${name}]`).click(),
    button: (name, o = {}) => page.getByRole('button', { name, ...o }),
  }
  const answer = answers({ world, replies, fire, notes })
  await page.exposeFunction('__ds', (kind, ...args) => answer[kind](...args))
  await page.addInitScript(kept => {
    try {
      for (const [k, v] of Object.entries(kept.local)) localStorage.setItem(k, v)
      for (const [k, v] of Object.entries(kept.session)) sessionStorage.setItem(k, v)
    } catch (err) {
      console.error(`storage: ${err}`)
    }
  }, world.storage)
  await page.addInitScript(BRIDGE)
  const hash = board.hash ?? board.section.hash ?? def.hash ?? ''
  await page.goto(`${url}/${def.entry ?? 'index.html'}#${hash}`)
  if (!def.entry) {
    await page.locator('#app > *').first().waitFor({ state: 'attached' })
    const isShut = board.isShut ?? board.section.isShut ?? def.isShut
    if (!isShut && !hash.startsWith('pop/')) await t.button('Expand sidebar').click().catch(() => notes.add('the sidebar did not open'))
  }
  await t.settle(board.wait ?? 350)
  await board.section.act?.(t)
  await board.act?.(t)
  if (!board.hover) await page.mouse.move(board.mouse?.[0] ?? width - 1, board.mouse?.[1] ?? height - 1)
  await t.settle(board.after ?? 150)
  return { page, notes, close: () => context.close() }
}
