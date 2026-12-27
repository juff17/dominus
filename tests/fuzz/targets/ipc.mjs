import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import '../stubs/register.mjs'
import { mutated, text, value } from '../junk.mjs'
import { fromDesktop } from '../desktop.mjs'

const MAY_START = new Set(['python3', 'gdbus', 'git', 'xdg-mime', 'hyprctl', 'swaymsg', 'wmctrl'])
const MOST_WINDOWS = 13
const TURNS = 3
const AGENTS = ['a1', 'a2', 'constructor']
const ANSWER = { build: '1.2.3', title: 'x' }

const ARGS = {
  'win:popOut': r => [r.pick([{ kind: 'agent', id: r.pick(AGENTS), tab: 'terminal' }, { kind: 'page', page: r.pick(['board', 'tickets', 'logs']) }])],
  'win:show': r => [r.int(40)],
  'win:closePopout': r => [r.int(40)],
  'win:showMain': r => [{ screen: r.pick(['tickets', 'settings', 'board']), id: text(r) }],
  'win:at': r => [r.pick(['terminal', 'changes'])],
  'hub:widgetFailed': r => ['agents', 'w1', text(r), text(r)],
  'terminals:take': r => [r.pick(AGENTS), r.chance(0.5), r.chance(0.5)],
  'terminals:drop': r => [r.pick(AGENTS)],
  'terminals:type': r => [r.pick(AGENTS), text(r), true],
  'terminals:typed': r => [r.int(5), text(r)],
  'api:call': r => [r.pick(['GET', 'POST', text(r)]), r.pick(['/v1/snapshot', text(r)]), { a: 1 }, r.pick([undefined, text(r)])],
  'api:upload': r => [r.pick(['/v1/images', text(r)]), new Uint8Array(4), r.pick(['image/png', text(r)])],
  'pty:open': r => [r.pick(AGENTS), r.pick([[], ['bash', '-l'], [text(r)]]), r.pick(['', '/nowhere']), 80, 24],
  'pty:write': r => [r.pick(AGENTS), text(r)],
  'pty:resize': r => [r.pick(AGENTS), 100, 30],
  'pty:close': r => [r.pick(AGENTS)],
  'logs:open': r => [r.pick(AGENTS), r.pick(['local/shop', text(r)])],
  'logs:close': r => [r.pick(AGENTS)],
  'open:url': r => [r.pick(['https://a.dev', 'javascript:alert(1)', 'file:///etc/passwd', ' https://a.dev', 'HTTPS://a.dev', text(r)])],
  'clipboard:write': r => [text(r)],
  'clipboard:image': () => [new Uint8Array(8)],
}
const PATHS = new Set(['open:path', 'open:reveal', 'open:editor', 'open:file'])
const WAITS_FOR_ITS_WINDOW = 'terminals:type'

export async function open(root) {
  process.env.DOMINUS_DEV = '1'
  const file = join(root, 'work', 'a.ts')
  writeFileSync(file, 'x\n')
  mkdirSync(join(root, 'work', 'folder'))
  const { file: at } = await import('../../../backend/core/contract.ts')
  const server = createServer((req, res) => {
    req.resume()
    if (req.url?.includes('stream') || req.url?.includes('events')) return void res.writeHead(200, { 'content-type': 'text/event-stream' }).write('event: x\ndata: {"a":1}\n\ndata: not json\n\n')
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(ANSWER))
  })
  await /** @type {Promise<void>} */ (new Promise(done => server.listen(at('api'), () => done())))
  const { BrowserWindow, seen } = await import('../stubs/electron.mjs')
  const { started } = await import('../stubs/child-process.mjs')
  await fromDesktop('main/main.ts')
  const own = pathToFileURL(join(import.meta.dirname, '../../../desktop/src/main/index.html')).href
  const { setMany } = await import('../../../backend/settings/settings.ts')
  setMany({ 'dictation.on': true })
  const channels = [...seen.handlers.keys(), ...seen.listeners.keys()]
  const notes = Object.fromEntries([...channels, 'permission', 'navigate'].map(c => [c, 0]))
  let shown = ''

  const pathFor = r => r.pick([file, join(root, 'work', 'folder'), 'work/a.ts', '../a', '~/a', '', text(r), `/${text(r)}`])
  function argsFor(r, channel) {
    const args = PATHS.has(channel) ? [pathFor(r), r.pick([3, 0, -1, 'x', 1e9])] : (ARGS[channel]?.(r) ?? [])
    return r.chance(0.3) ? args.map(a => (r.chance(0.6) ? (typeof a === 'object' && a !== null && !(a instanceof Uint8Array) ? mutated(r, a, 0.3) : value(r)) : a)) : args
  }

  async function send(r, win) {
    const channel = r.pick(channels)
    const args = argsFor(r, channel)
    notes[channel]++
    shown = `${shown}\n  ${channel} ${JSON.stringify(args)}`.slice(-4000)
    const event = { sender: win.webContents }
    const listener = seen.listeners.get(channel)
    if (listener) {
      try {
        listener(event, ...args)
      } catch (err) {
        return `${channel} threw, which stops the app with an error box: ${err instanceof Error ? err.stack : err}`
      }
      return ''
    }
    try {
      const answer = seen.handlers.get(channel)(event, ...args)
      if (channel !== WAITS_FOR_ITS_WINDOW) await answer
    } catch (err) {
      return err instanceof RangeError ? `${channel} ran out of stack` : ''
    }
    return ''
  }

  function permission(r, win) {
    notes.permission++
    const asked = r.pick(['media', 'geolocation', 'notifications', 'clipboard-read', 'fullscreen', 'openExternal', text(r)])
    const isOurs = r.chance(0.7)
    const url = isOurs ? own : r.pick(['https://evil.dev', '', `${own}x`, text(r)])
    const kinds = r.pick([['audio'], ['video'], ['audio', 'video'], [], undefined])
    const isMainFrame = r.chance(0.7)
    shown = JSON.stringify({ asked, url, kinds, isMainFrame })
    let got = false
    seen.permission(win.webContents, asked, ok => (got = ok), { requestingUrl: url, isMainFrame, mediaTypes: kinds })
    const isMic = asked === 'media' && isMainFrame && isOurs && kinds?.length === 1 && kinds[0] === 'audio'
    return got && !isMic ? 'a page was let use more than the microphone' : ''
  }

  function navigate(r, win) {
    notes.navigate++
    const url = r.pick(['https://evil.dev', 'file:///etc/passwd', `${own}#x`, 'data:text/html,x', text(r)])
    shown = url
    let isStopped = false
    win.webContents.emit('will-navigate', { preventDefault: () => (isStopped = true) }, url)
    if (!isStopped && url.split('#')[0] !== own) return `the app’s window went to ${JSON.stringify(url)}`
    return win.webContents.openHandler({ url }).action === 'deny' ? '' : 'a page opened a window of its own'
  }

  function outside() {
    const odd = seen.opened.find(([kind, what]) => (kind === 'path' && !(typeof what === 'string' && isAbsolute(what))) || (kind === 'url' && !(typeof what === 'string' && /^https?:/i.test(what))) || (kind === 'clipboard' && typeof what !== 'string'))
    if (odd) return `handed the desktop ${JSON.stringify(odd)}`
    const cmd = started.find(([program]) => !MAY_START.has(program) && !/\/(dominus|dominusd|code|xdg-open)$/.test(program))
    if (cmd) return `started ${JSON.stringify(cmd)}`
    const all = BrowserWindow.getAllWindows()
    if (all.length > MOST_WINDOWS) return `${all.length} windows are open`
    const hash = all.map(w => w.hash).find(h => !/^(pop\/(agent|page)\/|go\/|[a-z]+$|$)/.test(h ?? ''))
    return hash === undefined ? '' : `a window opened at ${JSON.stringify(hash)}`
  }

  async function run(r) {
    shown = ''
    started.length = 0
    seen.opened.length = 0
    seen.listeners.get('win:showMain')({ sender: null }, undefined)
    const [win] = BrowserWindow.getAllWindows()
    let bad = r.chance(0.1) ? permission(r, win) : r.chance(0.1) ? navigate(r, win) : ''
    for (let n = 1 + r.int(6); n > 0 && !bad; n--) bad = await send(r, r.pick(BrowserWindow.getAllWindows()) ?? win)
    for (let n = 0; n < TURNS; n++) await new Promise(done => setImmediate(done))
    bad ||= outside()
    for (const w of BrowserWindow.getAllWindows()) w.close()
    return bad || null
  }

  return { shown: () => shown, notes: () => notes, run, close: () => server.close() }
}
