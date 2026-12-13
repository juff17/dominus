import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { isHeadless, launch, until } from './harness.mjs'

let w
let d
let page
let shot
let nav
let toast
let t

before(async () => {
  t = await launch()
  ;({ w, d, page, shot, nav, toast } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

test('the board puts every agent in its lane, and the monitors under them', async () => {
  const lane = name => page.locator(`section[aria-label="${name}"]`)
  await lane('Needs you').locator('[data-agent=s-perm]').waitFor()
  await lane('Working').locator('[data-agent=s-work]').waitFor()
  await lane('Done').locator('[data-agent=s-done]').waitFor()
  await lane('Idle').getByText('nightly').waitFor()
  assert.match(await lane('Needs you').locator('[data-agent=s-perm]').innerText(), /npm test -- checkout/)
  assert.match(await lane('Done').locator('[data-agent=s-done]').innerText(), /Fixed the login bug/)
  assert.equal(await lane('Done').locator('button:not([data-agent])').count(), 0)
  assert.equal(await lane('Needs you').locator('button:not([data-agent])').count(), 0)
  await page.locator('section[aria-label=Monitors] [data-monitor="s-mon:t1"]').waitFor()
  assert.match(await page.locator('section[aria-label=Monitors]').innerText(), /PR #77 pipeline/)
  assert.match(await page.locator('[data-screen=board]').innerText(), /▲ 1/)
  assert.match(await page.locator('[data-screen=approvals]').innerText(), /\d/)
  await shot('board')
})

test('the app draws its own title bar: the screen shown, and the window buttons', async () => {
  assert.equal(await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximizable()), true)
  const bar = page.getByTestId('titlebar')
  assert.match(await bar.innerText(), /Board/)
  await nav('monitors')
  assert.match(await bar.innerText(), /Monitors/)
  await nav('board')
  for (const name of ['Minimize', 'Maximize', 'Close']) await bar.getByRole('button', { name }).waitFor()
})

test('Maximize fills the screen and Restore gives the window its size back', { skip: !isHeadless && 'Xvfb has no window manager to maximize a window' }, async () => {
  const bar = page.getByTestId('titlebar')
  const isMaximized = () => t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())
  const area = () => page.evaluate(() => innerWidth * innerHeight)
  const before = await area()
  await bar.getByRole('button', { name: 'Maximize' }).click()
  await until('the window to maximize', isMaximized)
  await bar.getByRole('button', { name: 'Restore' }).waitFor()
  await bar.getByRole('button', { name: 'Restore' }).click()
  await until('the window to restore', async () => !(await isMaximized()))
  await bar.getByRole('button', { name: 'Maximize' }).waitFor()
  await until('the page its size again', async () => (await area()) === before)
})

test('the working card shows its task on hover, and the filter narrows the board', async () => {
  await page.locator('section[aria-label=Working] [data-agent=s-work]').hover()
  const tip = page.getByRole('tooltip')
  await tip.waitFor()
  assert.match(await tip.innerText(), /Refactor the parser/)
  await shot('board-tooltip')
  await page.mouse.move(5, 5)
  await page.getByLabel('Filter agents').fill('parser')
  await until('the filter', async () => (await page.locator('.lanes [data-agent]').count()) === 1)
  await page.getByLabel('Filter agents').fill('')
  await page.getByRole('radio', { name: 'List' }).click()
  await page.locator('table[aria-label=Agents] [data-agent=s-done]').waitFor()
  assert.equal(await page.locator('table[aria-label=Agents] tr[data-agent]').first().getAttribute('data-agent'), 's-perm')
  await page.getByRole('radio', { name: 'Lanes' }).click()
})

test('the sidebar folds to icons and opens again', async () => {
  const width = () => page.locator('nav[aria-label=Dominus]').evaluate(n => n.getBoundingClientRect().width)
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await until('the sidebar to fold', async () => (await width()) === 64)
  await shot('sidebar-folded')
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  await until('the sidebar to open', async () => (await width()) === 232)
})

test('a card opens its session: the sidebar as it was, live terminal, inspector', async () => {
  await nav('board')
  await page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
  await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
  assert.equal(await page.locator('nav[aria-label=Dominus]').evaluate(n => n.getBoundingClientRect().width), 232)
  await until('the attached terminal', async () => /attached to job-perm/.test(await page.getByTestId('terminal').innerText()))
  await page.getByTestId('terminal').click()
  await page.keyboard.type('yes please')
  await until('the echo', async () => /yes please/.test(await page.getByTestId('terminal').innerText()))
  await shot('session-terminal')
  assert.match(await page.locator('aside[aria-label=Inspector]').innerText(), /Context\s*16% used/)
})

test('the Shell tab opens your shell in the agent’s folder', async () => {
  await page.getByRole('tab', { name: 'Shell', exact: true }).click()
  const term = page.getByTestId('terminal')
  await term.waitFor()
  await term.click()
  await page.keyboard.type('pwd; echo pty-$((6*7))\n')
  await until('the shell', async () => /pty-42/.test(await term.innerText()))
  assert.match(await term.innerText(), /projects\/api/)
})

test('leaving the shell keeps it: the Shell tab again finds it as it was', async () => {
  const term = page.getByTestId('terminal')
  await term.click()
  await page.keyboard.type('export KEPT=still-$((6*7))\n')
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await until('the agent terminal', async () => /attached to job-perm/.test(await term.innerText()))
  await page.locator('aside[aria-label=Agents] [data-agent=s-work]').click()
  await page.getByTestId('session-title').filter({ hasText: 'parser' }).waitFor()
  await page.locator('aside[aria-label=Agents] [data-agent=s-perm]').click()
  await page.getByTestId('session-title').filter({ hasText: 'flaky-test' }).waitFor()
  await page.getByRole('tab', { name: 'Shell', exact: true }).click()
  await until('the shell again', async () => /KEPT=still/.test(await term.innerText()))
  await term.click()
  await page.keyboard.type('echo $KEPT\n')
  await until('the same shell', async () => /still-42/.test(await term.innerText()))
  assert.equal((await d.get('/v1/agents/s-perm/shell')).body.argv[1], 'job-perm')
})

const TMUX = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim()
test('a drag on Claude Code in tmux selects whole lines and copies them', { skip: !TMUX && 'no tmux here' }, async () => {
  const dir = join(w.root, 'drag')
  mkdirSync(dir, { recursive: true })
  const sock = join(dir, 'tmux.sock')
  const conf = readFileSync(new URL('../../ghostty/tmux.conf', import.meta.url), 'utf8')
    .split('\n')
    .filter(l => /^set -g (set-clipboard|mouse|@claude_pane|@tmux_selects) |^bind -n MouseDrag1Pane /.test(l))
  assert.equal(conf.length, 5, 'tmux.conf still has its mouse lines')
  writeFileSync(join(dir, 'tmux.conf'), `${conf.join('\n')}\nset -g status off\n`)
  copyFileSync('/bin/sh', join(dir, 'claude'))
  chmodSync(join(dir, 'claude'), 0o755)
  writeFileSync(join(dir, 'tui.sh'), "printf '\\033[?1049h\\033[?1003h\\033[?1006h'\nfor i in 1 2 3 4 5 6 7 8; do echo \"line $i some words to select\"; done\nwhile read -r _; do :; done\n")
  const tmux = (...a) => spawnSync(TMUX, ['-S', sock, ...a], { encoding: 'utf8' }).stdout.trim()
  const term = page.getByTestId('terminal')
  try {
    await term.click()
    await page.keyboard.type(`${TMUX} set -s set-clipboard on; env -u TMUX ${TMUX} -S ${sock} -f ${join(dir, 'tmux.conf')} new-session ${join(dir, 'claude')} ${join(dir, 'tui.sh')}\n`)
    await until('the stand-in for Claude Code', async () => /line 8 some/.test(await term.innerText()))
    assert.equal(tmux('display', '-p', '#{pane_current_command} #{mouse_any_flag}'), 'claude 1')
    const row = async n => (await page.locator('.term .xterm-rows > div', { hasText: new RegExp(`^line ${n} some`) }).boundingBox()) ?? assert.fail(`line ${n} not drawn`)
    const [from, to] = [await row(3), await row(5)]
    await page.mouse.move(from.x + 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + 120, to.y + to.height / 2, { steps: 12 })
    await page.mouse.up()
    await until('tmux to copy', async () => tmux('display', '-p', '#{pane_in_mode}') === '0' && tmux('show-buffer').length > 0)
    assert.match(tmux('show-buffer'), /^line 3 some words to select\nline 4 some words to select\nline 5 /)
    if (!isHeadless) await until('the clipboard', async () => /^line 3 [\s\S]*\nline 5 /.test(await t.app.evaluate(({ clipboard }) => clipboard.readText())))
  } finally {
    spawnSync(TMUX, ['-S', sock, 'kill-server'])
  }
  await until('the shell again', async () => /\[exited\]|server exited/.test(await term.innerText()))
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
    const surface = page.getByRole('application', { name: /The agent's browser/ })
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

test('opening a finished agent marks it read, and a stopped one restarts', async () => {
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
  await until('s-done to move to Idle', async () => (await d.get('/v1/agents')).body.agents.find(a => a.id === 's-done')?.state === 'idle')
  await nav('board')
  await page.locator('section[aria-label=Idle]').getByText('nightly').click()
  await page.getByRole('button', { name: 'Restart' }).first().click()
  await until('claude respawn', async () => w.calls('claude-calls').some(c => c.args[0] === 'respawn' && c.args[1] === 'job-stopped'))
})

test('Changes: the files against main, side by side or inline, another base, keys, a note typed into the agent', async () => {
  const api = join(w.root, 'projects', 'api')
  const git = (...a) => {
    const r = spawnSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const lines = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`)
  git('checkout', '-qb', 'main')
  writeFileSync(join(api, 'login.js'), `${lines(20).join('\n')}\n`)
  git('add', '.')
  git('commit', '-qm', 'Start')
  git('checkout', '-qb', 'fix-login')
  writeFileSync(join(api, 'login.js'), `${lines(20).map(l => (l === 'line 3' ? 'cookie path /' : l)).join('\n')}\n`)
  git('commit', '-qam', 'Set the cookie path')
  writeFileSync(join(api, 'login.js'), `${lines(20).map(l => (l === 'line 3' ? 'cookie path /' : l === 'line 18' ? 'line eighteen' : l)).join('\n')}\n`)
  writeFileSync(join(api, 'notes.md'), 'Why the path\n')
  try {
    await nav('session')
    await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
    await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
    const tab = page.getByRole('tab', { name: /^Changes/ })
    await until('the count on the tab', async () => /2/.test(await tab.innerText()))
    await tab.click()
    const ch = page.getByTestId('changes')
    await ch.getByRole('button', { name: /Compare fix-login against main/ }).waitFor()
    const files = ch.locator('nav[aria-label="Changed files"]')
    assert.match(await files.innerText(), /login\.js[\s\S]*\+2[\s\S]*−2[\s\S]*M[\s\S]*notes\.md[\s\S]*\+1[\s\S]*A/)
    const body = page.getByTestId('diff-body')
    await until('the diff', async () => /cookie path \//.test(await body.innerText()))
    assert.ok(await body.locator('.cd-pair .cd-del').filter({ hasText: 'line 3' }).count())
    const gap = body.getByRole('button', { name: /Show \d+ unchanged lines/ })
    assert.equal(await gap.count(), 1)
    await gap.click()
    await until('the gap opened', async () => /line 10/.test(await body.innerText()))
    await shot('changes-split')
    await ch.getByRole('radio', { name: 'Inline' }).click()
    await body.locator('.cd-line.cd-add').first().waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('dominus.changes.layout')), 'inline')
    await page.keyboard.press('j')
    await until('notes.md open', async () => (await files.locator('[aria-current=true]').innerText()).includes('notes.md'))
    await until('its lines', async () => /Why the path/.test(await body.innerText()))
    await ch.getByRole('button', { name: /^Compare/ }).click()
    const menu = page.getByRole('menu', { name: 'Compare against' })
    assert.match(await menu.innerText(), /Uncommitted changes[\s\S]*2 files[\s\S]*fix-login against main[\s\S]*2 files[\s\S]*Set the cookie path/)
    await menu.getByRole('menuitemradio', { name: /Set the cookie path/ }).click()
    await until('the commit alone', async () => !/notes\.md/.test(await files.innerText()))
    await ch.getByRole('button', { name: /^Compare/ }).click()
    await page.getByRole('menuitemradio', { name: /Uncommitted changes/ }).click()
    await until('the uncommitted line', async () => /line eighteen/.test(await body.innerText()) || (await files.innerText()).includes('notes.md'))
    await files.getByRole('button', { name: /login\.js/ }).click()
    await until('line eighteen', async () => /line eighteen/.test(await body.innerText()))
    await body.locator('.cd-line.cd-add').filter({ hasText: 'line eighteen' }).hover()
    await page.getByRole('button', { name: 'Note to login-bug on line 18' }).click()
    await page.getByRole('form', { name: 'Note to login-bug on line 18' }).locator('textarea').fill('Why eighteen?')
    await page.getByRole('button', { name: 'Send to login-bug' }).click()
    await until('sent', async () => /Sent to login-bug/.test(await toast().innerText()))
    await shot('changes-note')
    await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
    await until('the note in its terminal', async () => /About login\.js:18 \(`line eighteen`\): Why eighteen\?/.test(await page.getByTestId('terminal').innerText()))
    await nav('board')
    const done = page.locator('section[aria-label="Done"] [data-agent=s-done]')
    await until('its files to review', async () => (await done.count()) === 1 && /2 files to review/.test(await done.innerText()))
    await done.click()
    await page.getByRole('tab', { name: /^Changes/ }).click()
    await ch.getByRole('button', { name: /^Compare/ }).click()
    await page.getByRole('menuitemradio', { name: /fix-login against main/ }).click()
    for (const name of [/login\.js/, /notes\.md/]) {
      await files.getByRole('button', { name }).click()
      await ch.getByRole('checkbox', { name: 'Viewed', exact: true }).check()
      await until('marked', async () => /✓/.test(await files.getByRole('button', { name }).innerText()))
    }
    await nav('board')
    await page.locator('section[aria-label="Idle"]').getByText('login-bug').waitFor()
    assert.equal(await done.count(), 0)
  } finally {
    for (const f of ['login.js', 'notes.md', '.git']) rmSync(join(api, f), { recursive: true, force: true })
    spawnSync('git', ['init', '-q', api])
  }
})

test('Changes: code colored by its language, from the whole file, plain where unknown', async () => {
  const api = join(w.root, 'projects', 'api')
  const git = (...a) => {
    const r = spawnSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const doc = n => ['const a = 1', '/**', ...Array.from({ length: 20 }, (_, i) => (i + 1 === n ? ' * changed doc' : ` * doc ${i + 1}`)), ' */', 'export const b = "two"', ''].join('\n')
  writeFileSync(join(api, 'a.ts'), doc(0))
  git('add', '.')
  git('commit', '-qm', 'Start')
  writeFileSync(join(api, 'a.ts'), doc(15))
  mkdirSync(join(api, 'bin'), { recursive: true })
  writeFileSync(join(api, 'bin', 'run'), '#!/usr/bin/env bash\necho "hi"\n')
  writeFileSync(join(api, 'notes.xyz'), 'if "plain" then\n')
  try {
    await nav('session')
    await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
    await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
    await page.getByRole('tab', { name: /^Changes/ }).click()
    const ch = page.getByTestId('changes')
    const files = ch.locator('nav[aria-label="Changed files"]')
    const body = page.getByTestId('diff-body')
    const open = async (name, text) => {
      await files.getByRole('button', { name }).click()
      await until(`${name} open`, async () => text.test(await body.innerText()))
    }
    for (const layout of ['Side by side', 'Inline']) {
      await ch.getByRole('radio', { name: layout }).click()
      await open(/a\.ts/, /changed doc/)
      await until(`a.ts colored, ${layout}`, async () => (await body.locator('.cd-add .hljs-comment').filter({ hasText: 'changed doc' }).count()) === 1)
      assert.ok(await body.locator('.cd-del .hljs-comment').filter({ hasText: 'doc 15' }).count())
      assert.ok(await body.locator('.hljs-comment').filter({ hasText: 'doc 13' }).count())
      await open(/run/, /echo/)
      await until(`bin/run colored, ${layout}`, async () => (await body.locator('.cd-add .hljs-string').filter({ hasText: '"hi"' }).count()) === 1)
      await open(/notes\.xyz/, /plain/)
      assert.equal(await body.locator('.cd-t span').count(), 0)
    }
    await open(/a\.ts/, /changed doc/)
    await shot('changes-colored')
    assert.equal(await page.locator('.banner[role=alert]').count(), 0)
  } finally {
    for (const f of ['a.ts', 'bin', 'notes.xyz', '.git']) rmSync(join(api, f), { recursive: true, force: true })
    spawnSync('git', ['init', '-q', api])
  }
})

test('New agent starts a background agent with what the form says', async () => {
  await nav('board')
  await page.getByRole('button', { name: 'New agent' }).click()
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  await dialog.getByLabel('Task').fill('Add a health check endpoint')
  await dialog.locator('button[aria-pressed]').filter({ hasText: 'web' }).click()
  await dialog.getByRole('radio', { name: 'Current branch' }).click()
  await dialog.getByRole('combobox', { name: 'Model' }).selectOption('sonnet')
  await dialog.getByRole('combobox', { name: 'Permission mode' }).selectOption('plan')
  await dialog.getByRole('combobox', { name: 'Effort' }).selectOption('high')
  await shot('new-agent')
  const before = w.calls('claude-calls').length
  await dialog.getByRole('button', { name: 'Start agent' }).click()
  const bg = await until('claude --bg', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--bg'))
  assert.ok(bg.args.includes('plan'), bg.args.join(' '))
  assert.ok(bg.args.includes('sonnet'), bg.args.join(' '))
  assert.match(bg.args.at(-1), /Add a health check endpoint/)
  assert.match(bg.cwd ?? JSON.stringify(bg), /projects\/web/)
  assert.ok(!bg.args.includes('--name'), bg.args.join(' '))
  await page.getByTestId('session-title').waitFor()
  await page.getByTestId('session-title').filter({ hasText: 'Add a health check endpoint' }).waitFor()
})

test('a pasted screenshot shows as a thumbnail, not text in the task: a click opens it, × takes it out', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  await t.app.evaluate(async ({ clipboard, nativeImage, ClipboardItem }, b64) => {
    await clipboard.write([new ClipboardItem({ 'image/png': nativeImage.createFromBuffer(Buffer.from(b64, 'base64')).toPNG() })])
  }, png)
  await nav('board')
  await page.getByRole('button', { name: 'New agent' }).click()
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  const task = dialog.getByLabel('Task')
  await task.fill('Fix this')
  await task.press('Control+V')
  const open = dialog.getByRole('button', { name: 'Open Image #1' })
  await open.waitFor()
  assert.equal(await task.inputValue(), 'Fix this')
  await until('the thumbnail to load', async () => (await open.locator('img').evaluate(i => i.naturalWidth)) > 0)
  assert.equal(await toast().filter({ hasText: "wasn't added" }).count(), 0)

  await open.click()
  const view = page.getByRole('dialog', { name: 'Image #1' })
  await view.waitFor()
  await shot('pasted-image')
  await page.keyboard.press('Escape')
  await view.waitFor({ state: 'detached' })
  assert.equal(await dialog.count(), 1)

  await dialog.getByRole('button', { name: 'Remove Image #1' }).click()
  await open.waitFor({ state: 'detached' })
  assert.equal(await task.inputValue(), 'Fix this')

  await task.press('Control+V')
  await dialog.getByRole('button', { name: 'Open Image #2' }).waitFor()
  assert.equal(await task.inputValue(), 'Fix this')
  const before = w.calls('claude-calls').length
  await dialog.getByRole('button', { name: 'Start agent' }).click()
  const bg = await until('claude --bg', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--bg'))
  assert.match(bg.args.at(-1), /\[Image #1\] is \/\S+\.png\b/)
  assert.match(bg.args.at(-1), /My prompt:\nFix this$/)
})

test('the palette finds agents and runs actions', async () => {
  await nav('board')
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Search or run' })
  await dialog.waitFor()
  await page.keyboard.type('parser')
  await dialog.getByRole('option').first().waitFor()
  assert.match(await dialog.getByRole('option').first().innerText(), /parser/)
  await shot('palette')
  await page.keyboard.press('Enter')
  await page.getByTestId('session-title').filter({ hasText: 'parser' }).waitFor()
})

test('a dialog keeps Tab inside it, and New agent keeps what was chosen while the app reloads', async () => {
  await nav('board')
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog', { name: 'Search or run' }).waitFor()
  const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))
  for (let i = 0; i < 10; i++) await page.keyboard.press('Tab')
  assert.equal(await inDialog(), true, 'Tab left the palette')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+Tab')
  assert.equal(await inDialog(), true, 'Shift+Tab left the palette')
  await t.escape()

  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  await dialog.getByRole('combobox', { name: 'Model' }).selectOption('haiku')
  await dialog.getByRole('combobox', { name: 'Effort' }).selectOption('max')
  await d.post('/v1/prs/refresh?wait=true')
  await new Promise(r => setTimeout(r, 1000))
  assert.equal(await dialog.getByRole('combobox', { name: 'Model' }).inputValue(), 'haiku')
  assert.equal(await dialog.getByRole('combobox', { name: 'Effort' }).inputValue(), 'max')
  for (let i = 0; i < 30; i++) await page.keyboard.press('Tab')
  assert.equal(await inDialog(), true, 'Tab left New agent')
  await t.escape()
})

const readEveryFile = async () => {
  const files = page.locator('section[aria-label=Diff] [data-diff-file]')
  const n = await files.count()
  for (let i = 0; i < n; i++) {
    await files.nth(i).scrollIntoViewIfNeeded()
    const box = files.nth(i).getByRole('checkbox', { name: 'Viewed' })
    assert.equal(await box.isDisabled(), false, 'Viewed ticks without scrolling to the end')
    await box.check()
    assert.equal(await files.nth(i).locator('button[aria-expanded]').getAttribute('aria-expanded'), 'false', 'Viewed folds the file')
  }
  return n
}

test('approvals: a push is read whole before it runs, a reply is edited, one is rejected, a failed one dismissed', async () => {
  await nav('approvals')
  await page.locator('[data-proposal="1001-push-gad"]').click()
  await page.getByTestId('proposal-title').waitFor()
  await page.getByTestId('diff').first().waitFor()
  const push = page.getByRole('button', { name: 'Push', exact: true })
  const files = page.locator('section[aria-label=Diff] [data-diff-file]')
  const n = await files.count()
  assert.ok(n >= 1)
  assert.equal(await push.isDisabled(), true)
  const fold = files.first().locator('button[aria-expanded]')
  await fold.click()
  assert.equal(await fold.getAttribute('aria-expanded'), 'false')
  assert.equal(await files.first().getByTestId('diff').count(), 0)
  await fold.click()
  await files.first().getByTestId('diff').waitFor()
  await shot('approvals-push')
  assert.equal(await push.isDisabled(), true)
  await readEveryFile()
  await until('Push to unlock once every file was viewed', async () => !(await push.isDisabled()))
  await push.click()
  await until('1001 pushed', async () => (await d.get('/v1/proposals/1001-push-gad')).body.status === 'done')
  const landed = spawnSync('git', ['-C', w.origin, 'rev-parse', 'refs/heads/jl/sync-retry'], { encoding: 'utf8' }).stdout.trim()
  assert.equal(landed, w.shas.head)

  await page.locator('[data-proposal="1002-reply-ci"]').click()
  await page.getByLabel('Body').fill('Fixed in the next commit, thanks.')
  await page.locator('[data-proposal="1003-retry"]').click()
  await page.getByTestId('proposal-title').filter({ hasText: 'Retry' }).waitFor()
  await page.locator('[data-proposal="1002-reply-ci"]').click()
  await until('the edited reply back', async () => (await page.getByLabel('Body').inputValue()) === 'Fixed in the next commit, thanks.')
  assert.match(await page.locator('section[aria-label=Proposal] header').innerText(), /gl ci-playground !128/)
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  const reply = await until('1002 posted', async () => w.calls('forge-calls').find(c => c.includes('POST') && c.some(a => /discussions\/d-12\/notes$/.test(a))))
  assert.ok(reply.includes('body=Fixed in the next commit, thanks.'))

  await page.locator('[data-proposal="1007-comment-ci"]').click()
  await page.getByTestId('comment-place').waitFor()
  const bar = await page.getByRole('toolbar', { name: 'Actions' }).boundingBox()
  const bodyBox = await page.getByLabel('Body').boundingBox()
  assert.ok(bar && bodyBox && bar.y < bodyBox.y, 'the actions are above the body')
  assert.equal(await page.getByRole('button', { name: 'Open file in editor' }).isDisabled(), false)
  await page.getByRole('button', { name: 'Open line in MR ↗' }).waitFor()
  assert.match(await page.getByTestId('comment-place').innerText(), /cache: \{[\s\S]*Your comment on line 12[\s\S]*key: \$CI_COMMIT_REF_SLUG/)
  assert.equal(await page.getByRole('toolbar', { name: 'Actions' }).getByRole('button', { name: /PR ↗|MR ↗/ }).count(), 0, 'one link to the MR, the line’s')
  await shot('approvals-comment-mr')
  await page.getByRole('button', { name: 'Reject' }).click()
  await until('1007 rejected', async () => (await d.get('/v1/proposals/1007-comment-ci')).body.status === 'rejected')

  await page.locator('[data-proposal="1003-retry"]').click()
  await page.getByRole('button', { name: 'Reject' }).click()
  await until('1003 rejected', async () => (await d.get('/v1/proposals/1003-retry')).body.status === 'rejected')

  await page.locator('[data-proposal="1004-push-fail"]').click()
  await page.getByTestId('proposal-title').filter({ hasText: 'FAIL push' }).waitFor()
  await until('Push to unlock on the Viewed marks 1001 left at the same session and head', async () => !(await push.isDisabled()))
  assert.ok((await files.count()) >= 1)
  assert.equal(await files.locator('button[aria-expanded="true"]').count(), 0, 'files viewed already come folded')
  assert.equal(await files.getByRole('checkbox', { name: 'Viewed', checked: false }).count(), 0)
  await push.click()
  await page.locator('.banner').filter({ hasText: 'This failed' }).waitFor()
  await page.getByRole('toolbar', { name: 'Actions' }).getByRole('button', { name: 'Dismiss' }).click()
  await until('1004 gone', async () => (await d.get('/v1/proposals/1004-push-fail')).status === 404)
})

test('approvals: a comment shows its context under it, its code and links opening on the forge at the commit it was read on', async () => {
  await t.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('open:url')
    ipcMain.handle('open:url', (_e, url) => {
      globalThis.openedUrls = [...(globalThis.openedUrls ?? []), url]
      return ''
    })
  })
  await nav('approvals')
  await page.locator('[data-proposal="1006-comment-gad"]').click()
  const context = page.getByTestId('comment-context')
  await context.waitFor()
  assert.match(await context.innerText(), /^Why\s+The caller at lib\/run\.js:10-12 already retries\./i)
  await shot('approvals-comment')
  await context.getByRole('link', { name: 'lib/run.js:10-12' }).click()
  await context.getByRole('link', { name: 'https://example.com/retries' }).click()
  await page.getByRole('button', { name: 'Open line in PR ↗' }).click()
  const urls = await until('the links opened', async () => {
    const all = await t.app.evaluate(() => globalThis.openedUrls ?? [])
    return all.length >= 3 && all
  })
  assert.deepEqual(urls.slice(-3), ['https://github.com/jl/gad/blob/abc1234/lib/run.js#L10-L12', 'https://example.com/retries', `https://github.com/jl/gad/pull/77/files#diff-${createHash('sha256').update('src/sync.js').digest('hex')}R4`])
  assert.equal(await page.getByLabel('Body').inputValue(), 'This retries a 4xx too. Retry 5xx only.')
})

test('monitors: running, PRs with the attach drawer, pipelines and their gates, a log watcher', async () => {
  await nav('monitors')
  await page.locator('[data-monitor="s-mon:t1"]').waitFor()
  await shot('monitors-running')

  await page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'PRs' }).click()
  await page.getByRole('button', { name: 'Refresh' }).click()
  const row = page.locator('tr[data-pr="https://github.com/jl/dotfiles/pull/44"]')
  await row.waitFor()
  await row.locator('input[type=checkbox]').check()
  const drawer = page.locator('aside[aria-label="Attach a monitor"]')
  await drawer.waitFor()
  await drawer.getByRole('radio', { name: '24h' }).click()
  await shot('monitors-prs')
  const before = w.calls('claude-calls').length
  await drawer.getByRole('button', { name: 'Start' }).click()
  const bg = await until('pr-babysit', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--bg'))
  assert.match(bg.args.at(-1), /pr-babysit/)
  assert.match(bg.args.at(-1), /dotfiles\/pull\/44/)

  await page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'Pipelines' }).click()
  await page.getByRole('button', { name: 'Refresh' }).click()
  const gate = page.locator('[data-gate]').first()
  await gate.waitFor()
  await shot('monitors-pipelines')
  await gate.getByRole('button', { name: 'Run' }).click()
  await until('the gate’s result', async () => (await toast().count()) > 0)
  const pipesBefore = w.calls('claude-calls').length
  await page.getByLabel('Pipeline to watch').fill('github.com/jl/dotfiles@main')
  await page.getByRole('button', { name: 'Start watching' }).click()
  const watch = await until('pipeline-watch', async () => w.calls('claude-calls').slice(pipesBefore).find(c => c.args[0] === '--bg'))
  assert.match(watch.args.at(-1), /pipeline-watch/)

  await page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'Log watcher' }).click()
  const form = page.locator('form[aria-label="New log watcher"]')
  await form.waitFor()
  await form.getByRole('radio', { name: 'qa', exact: true }).click()
  assert.equal(await form.getByRole('radio', { name: /Docker/ }).isDisabled(), true)
  await form.getByRole('radio', { name: 'local', exact: true }).click()
  assert.equal(await form.getByRole('radio', { name: /Docker/ }).getAttribute('aria-checked'), 'true')
  await form.getByRole('radio', { name: /Docker/ }).click()
  await form.getByLabel('Watch for').fill('TimeoutError in the worker')
  await shot('monitors-logs')
  const logsBefore = w.calls('claude-calls').length
  await page.getByRole('button', { name: 'Start watching' }).click()
  const logs = await until('log-watcher', async () => w.calls('claude-calls').slice(logsBefore).find(c => c.args[0] === '--bg'))
  assert.match(logs.args.at(-1), /log-watcher/)

  await nav('monitors')
  await page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'Running' }).click()
  await page.locator('[data-monitor="s-mon:t1"]').click()
  const said = async () => ((await toast().count()) ? await toast().innerText() : '')
  const saidBefore = await said()
  await page.locator('aside[aria-label="Selected monitor"]').getByRole('button', { name: 'Stop' }).click()
  await t.answer(true)
  await until('the stop’s answer', async () => {
    const now = await said()
    return now && now !== saidBefore
  })
})

test('Stop is not offered on a busy agent, and a monitor asks first', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-perm]').click()
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  assert.equal(await stop.isDisabled(), true)
  assert.match(await stop.getAttribute('title'), /Only Done and Idle/)
  await nav('board')
  const before = (await d.get('/v1/monitors')).body.monitors.length
  await page.locator('section[aria-label=Monitors]').getByRole('button', { name: 'Stop monitor' }).click()
  assert.equal(await t.answer(false), 'Stop monitor PR #77 pipeline? babysit-77 and its other monitors keep running.')
  assert.equal((await d.get('/v1/monitors')).body.monitors.length, before)
  await page.locator('section[aria-label=Monitors] [data-monitor="s-mon:t1"]').waitFor()
})

test('tickets: the sprint board from Jira, a ticket’s drawer, starting its worker', async () => {
  await nav('tickets')
  await page.locator('[data-ticket=ENG-1]').waitFor()
  assert.match(await page.locator('main[aria-label=Tickets] header').innerText(), /Payments/)
  await page.locator('[data-ticket=ENG-1]').click()
  const drawer = page.locator('aside[aria-label=ENG-1]')
  await drawer.waitFor()
  await shot('tickets')
  const before = w.calls('claude-calls').length
  await drawer.getByRole('button', { name: 'Start worker' }).click()
  const bg = await until('ticket-work', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--bg'))
  assert.match(bg.args.at(-1), /ticket-work .*ENG-1/)
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'detached' })
  await page.locator('[data-ticket=ENG-1]').click()
  await drawer.waitFor()
  const picker = page.getByRole('dialog', { name: 'Pick a board' })
  await page.getByRole('button', { name: 'Board…' }).click()
  await picker.waitFor()
  await page.evaluate(() => document.activeElement?.blur())
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
  assert.equal(await drawer.count(), 1)
  await page.getByRole('button', { name: 'Board…' }).click()
  await picker.getByLabel('Board name').fill('Pay')
  await picker.getByRole('option').filter({ hasText: 'Payments' }).click()
  await picker.waitFor({ state: 'detached' })
})

test('a session started on a ticket opens it in Jira from its header; any other has no Jira button', async () => {
  const id = await until('the worker linked', async () => Object.entries((await d.get('/v1/tickets')).body.sessions ?? {}).find(([, x]) => x.key === 'ENG-1')?.[0])
  await t.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('open:url')
    ipcMain.handle('open:url', (_e, url) => {
      globalThis.openedUrls = [...(globalThis.openedUrls ?? []), url]
      return ''
    })
  })
  await nav('session')
  await page.locator(`aside[aria-label=Agents] [data-agent="${id}"]`).click()
  const jira = page.getByRole('button', { name: 'Open ENG-1 in Jira' })
  await jira.waitFor()
  assert.equal(await jira.innerText(), 'Jira ↗')
  assert.equal(await jira.getAttribute('title'), 'Open ENG-1 in Jira')
  await shot('session-ticket')
  await jira.click()
  const urls = await until('the link opened', () => t.app.evaluate(() => globalThis.openedUrls))
  assert.match(urls.at(-1), /\/browse\/ENG-1$/)
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
  await page.getByRole('button', { name: 'Open folder' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /in Jira/ }).count(), 0)
})

test('tickets: with no Jira token, setup says what is missing', async () => {
  const s = await launch({ prepare: x => delete x.env.JIRA_API_TOKEN })
  try {
    await s.nav('tickets')
    const panel = s.page.getByRole('region', { name: 'Set up Tickets' })
    await panel.waitFor()
    const row = name => panel.locator(`[data-setup="${name}"]`).textContent()
    assert.match(await row('Jira API token'), /not set: Settings › Jira/)
    assert.match(await row('Jira site'), /set$/)
    assert.match(await row('Team board'), /board 42/)
    assert.equal(await panel.getByRole('button', { name: 'Pick a board…' }).isDisabled(), true)
    const text = await panel.textContent()
    assert.doesNotMatch(text, /me@example\.com|127\.0\.0\.1/)
    await panel.getByRole('button', { name: 'Set up Jira in Settings…' }).click()
    const login = s.page.locator('[data-setting-fact=jira-login]')
    await login.waitFor()
    assert.equal(await login.locator('[data-jira-token]').getAttribute('data-jira-token'), 'unset')
    assert.equal(await login.getByLabel('Jira site').isDisabled(), true, 'the environment sets the site')
    assert.match(await login.locator('[data-jira-env=site]').textContent(), /JIRA_SITE/)
    assert.equal(await login.locator('[data-scope]').count() > 10, true)
  } finally {
    await s.close()
  }
})

test('todo: add by hand, finish, undo, and hand one off', async () => {
  await nav('todo')
  await page.locator('[data-todo=a1]').waitFor()
  await shot('todo')
  await page.getByLabel('Describe a todo').fill('Check the API docs')
  await page.getByRole('button', { name: 'Add by hand' }).click()
  await page.getByRole('dialog', { name: 'Add a todo' }).getByRole('button', { name: 'Add todo' }).click()
  const added = await until('the new todo', async () => (await d.get('/v1/todos')).body.todos.find(t => t.title === 'Check the API docs'))
  const item = page.locator(`[data-todo="${added.id}"]`)
  await item.waitFor()
  await item.getByRole('button', { name: 'Done' }).click()
  await until('it done', async () => (await d.get('/v1/todos')).body.todos.find(t => t.id === added.id)?.doneAt)
  await page.getByText(/done today/).click()
  await item.getByRole('button', { name: 'Undo' }).click()
  await until('it open again', async () => (await d.get('/v1/todos')).body.todos.find(t => t.id === added.id)?.doneAt === null)
  await page.locator('[data-todo=a1]').getByRole('button', { name: 'Hand off' }).click()
  const bar = page.locator('[aria-label="Hand off"]')
  await bar.waitFor()
  const before = w.calls('claude-calls').length
  await bar.getByRole('button', { name: 'Hand off' }).click()
  const bg = await until('the handoff', async () => w.calls('claude-calls').slice(before).find(c => c.args[0] === '--bg'))
  assert.match(bg.args.at(-1), /release notes/)
})

test('todo: add by hand with every field, and edit one', async () => {
  await nav('todo')
  await page.locator('[data-todo=a1]').waitFor()
  const web = join(w.root, 'projects', 'web')
  const todos = async () => (await d.get('/v1/todos')).body.todos

  await page.getByRole('button', { name: 'Add by hand' }).click()
  const form = page.getByRole('dialog', { name: 'Add a todo' })
  const save = form.getByRole('button', { name: 'Add todo' })
  assert.ok(await save.isDisabled(), 'no title, no save')
  await form.getByLabel('Title').fill('   ')
  assert.ok(await save.isDisabled(), 'only spaces, no save')
  await form.getByLabel('Title').fill('Tidy the web client')
  await form.getByRole('combobox', { name: 'Category' }).selectOption('bug')
  await form.getByRole('combobox', { name: 'Type' }).selectOption('chore')
  await form.getByLabel('Note').fill('Two lines\nof note')
  await form.getByRole('group', { name: 'Repo' }).getByRole('button', { name: 'web', exact: true }).click()
  await shot('todo-add')
  await save.click()
  await form.waitFor({ state: 'detached' })
  const added = await until('the todo added', async () => (await todos()).find(t => t.title === 'Tidy the web client'))
  assert.deepEqual([added.category, added.type, added.note, added.repo, added.root], ['bug', 'chore', 'Two lines\nof note', 'web', web])
  const row = page.locator(`[data-todo="${added.id}"]`)
  await page.locator('section[aria-label=bug]').locator(`[data-todo="${added.id}"]`).waitFor()

  await row.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit todo' })
  assert.equal(await edit.getByLabel('Title').inputValue(), 'Tidy the web client')
  assert.equal(await edit.getByLabel('Note').inputValue(), 'Two lines\nof note')
  assert.equal(await edit.getByRole('combobox', { name: 'Category' }).inputValue(), 'bug')
  assert.equal(await edit.getByRole('combobox', { name: 'Type' }).inputValue(), 'chore')
  assert.equal(await edit.getByRole('group', { name: 'Repo' }).getByRole('button', { name: 'web', exact: true }).getAttribute('aria-pressed'), 'true')
  await edit.getByLabel('Title').fill('Something else')
  await edit.getByRole('button', { name: 'Cancel' }).click()
  await edit.waitFor({ state: 'detached' })
  assert.equal((await todos()).find(t => t.id === added.id).title, 'Tidy the web client')

  await row.getByRole('button', { name: 'Edit' }).click()
  await edit.getByLabel('Title').fill('Tidy the API client')
  await edit.getByRole('combobox', { name: 'Category' }).selectOption('feature')
  await edit.getByRole('combobox', { name: 'Type' }).selectOption('none')
  assert.equal(await edit.getByRole('note').count(), 0, 'no move, no warning')
  await edit.getByRole('group', { name: 'Repo' }).getByRole('button', { name: 'api', exact: true }).click()
  await edit.getByRole('note').filter({ hasText: /drops its branch, worktree and Claude session/ }).waitFor()
  await shot('todo-edit')
  await edit.getByRole('button', { name: 'Save' }).click()
  await edit.waitFor({ state: 'detached' })
  const changed = (await todos()).find(t => t.id === added.id)
  assert.deepEqual([changed.title, changed.category, changed.type, changed.repo], ['Tidy the API client', 'feature', null, 'api'])
  await row.filter({ hasText: 'Tidy the API client' }).waitFor()
  await page.locator('section[aria-label=feature]').locator(`[data-todo="${added.id}"]`).waitFor()

  await row.getByRole('button', { name: 'Edit' }).click()
  assert.equal((await d.call('DELETE', `/v1/todos/${added.id}`)).status, 204)
  await edit.getByRole('button', { name: 'Save' }).click()
  await edit.getByRole('alert').filter({ hasText: /gone/ }).waitFor()
  await row.waitFor({ state: 'detached' })
  await edit.getByRole('button', { name: 'Cancel' }).click()
})

test('todo: File it still has Claude file the text', async () => {
  await nav('todo')
  const before = w.calls('claude-calls').length
  await page.getByLabel('Describe a todo').fill('remember to rotate the keys')
  await page.getByRole('button', { name: 'File it' }).click()
  await until('the filer', async () => w.calls('claude-calls').slice(before).some(c => c.args.join(' ').includes('remember to rotate the keys')))
  assert.equal(await page.getByLabel('Describe a todo').inputValue(), '')
})

test('todo: one Claude is still filing offers no edit', async () => {
  const file = w.box.env.TODO_FILE
  const store = JSON.parse(readFileSync(file, 'utf8'))
  store.items.push({ id: 'f9', title: 'Being filed', cat: 'bug', note: '', by: 'claude', created: Date.now(), done: null, root: '', repo: '', filing: { started: Date.now() } })
  writeFileSync(file, JSON.stringify(store))
  await nav('todo')
  const row = page.locator('[data-todo=f9]')
  await row.getByRole('button', { name: 'Drop' }).waitFor()
  assert.equal(await row.getByRole('button', { name: 'Edit' }).count(), 0)
  await row.getByRole('button', { name: 'Drop' }).click()
  await row.waitFor({ state: 'detached' })
})

test('diagrams: the one the finished agent drew, drawn again from its Mermaid source', async () => {
  await nav('diagrams')
  await page.locator('[data-diagram]').first().waitFor()
  const img = page.getByTestId('diagram-image')
  await img.waitFor()
  await until('the image to load', async () => (await img.evaluate(i => i.naturalWidth)) > 0)
  assert.ok((await img.evaluate(i => i.naturalWidth)) > 1, 'mermaid.js drew it, not the 1px PNG')
  assert.equal(await page.evaluate(() => typeof window.mermaid?.render), 'function')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await shot('diagrams')
})

test('session Diagrams tab: flips through that agent’s diagrams in place', async () => {
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await page.getByRole('tab', { name: /Diagrams/ }).click()
  const view = page.locator('section[aria-label="Session diagrams"]')
  await view.locator('[data-diagram][aria-current=page]').waitFor()
  assert.match(await view.textContent(), /Login flow/)
  assert.match(await view.textContent(), /1 of 1/)
  const img = view.getByTestId('diagram-image')
  await until('the image to load', async () => (await img.evaluate(i => i.naturalWidth)) > 0)
  assert.equal(await page.getByRole('tab', { name: /Diagrams/ }).getAttribute('aria-selected'), 'true')
  await shot('session-diagrams')
  await view.getByRole('button', { name: 'Full view' }).click()
  await page.locator('aside[aria-label=Diagrams] [data-diagram][aria-current=page]').waitFor()
})

test('settings: change one, see it saved, reset it, search them all', async () => {
  await nav('settings')
  await page.locator('[data-section=newAgent]').click()
  const model = page.locator('[data-setting="newAgent.task.model"]')
  await model.waitFor()
  await model.getByRole('combobox', { name: 'Model' }).selectOption('sonnet')
  await until('the setting saved', async () => {
    const s = (await d.get('/v1/settings')).body
    return s.sections.flatMap(x => x.rows).find(r => r.key === 'newAgent.task.model')?.value === 'sonnet'
  })
  await shot('settings')
  await page.locator('[data-section=general]').click()
  await page.getByRole('button', { name: 'Reset all settings' }).click()
  assert.match(await t.answer(true), /every setting back to its default/)
  await until('the setting reset', async () => {
    const s = (await d.get('/v1/settings')).body
    return s.sections.flatMap(x => x.rows).find(r => r.key === 'newAgent.task.model')?.value === 'opus'
  })
  await page.getByLabel('Search settings').fill('sandbox')
  await page.locator('main[aria-label="Search results"] [data-setting]').first().waitFor()
})

test('× on a session row stops it, and Don’t ask again stops the next without asking', async () => {
  const askStop = async () => (await d.get('/v1/settings')).body.sections.flatMap(x => x.rows).find(r => r.key === 'hub.askStopAgent')?.value
  const stops = () => w.calls('claude-calls').filter(c => c.args[0] === 'stop' && c.args[1] === 'job-done').length
  await nav('session')
  const side = page.locator('aside[aria-label=Agents]')
  await side.locator('[data-agent=s-work]').focus()
  assert.equal(await page.getByRole('button', { name: 'Stop parser' }).count(), 0)
  await side.locator('[data-agent=s-done]').focus()
  await page.getByRole('button', { name: 'Stop login-bug' }).click()
  const q = page.getByRole('alertdialog')
  await q.getByLabel("Don't ask again").check()
  await shot('stop-ask')
  await q.getByRole('button', { name: 'Stop', exact: true }).click()
  await until('claude stop job-done', async () => stops() === 1)
  await until('the question turned off', async () => (await askStop()) === false)
  await side.locator('[data-agent=s-done]').focus()
  await page.getByRole('button', { name: 'Stop login-bug' }).click()
  await until('claude stop job-done again', async () => stops() === 2)
  assert.equal(await page.getByRole('alertdialog').count(), 0)
  await d.call('DELETE', '/v1/settings/hub.askStopAgent')
})

test('the terminal panel keeps one shell from your home folder across screens, and starts afresh after exit', async () => {
  const home = await t.app.evaluate(({ app }) => app.getPath('home'))
  const panel = page.getByTestId('terminal-panel')
  const term = page.getByTestId('panel-terminal')
  const bar = page.getByTestId('titlebar')
  await nav('session')
  const screen = page.locator('.screen')
  const before = await screen.boundingBox()
  await page.keyboard.press('Control+Backquote')
  await panel.and(page.locator('.open')).waitFor()
  assert.deepEqual(await screen.boundingBox(), before)
  await term.click()
  await page.keyboard.type('pwd; export PANEL=kept-$((6*7))\n')
  await until('the panel shell', async () => (await term.innerText()).includes(home))
  await shot('terminal-panel')
  await page.keyboard.type('cd /tmp; for i in 1 2 3; do sleep 0.4; echo tick-$i; done\n')
  await page.keyboard.press('Control+Backquote')
  await until('the panel hidden', async () => !(await panel.evaluate(el => el.classList.contains('open'))))
  await page.getByRole('tab', { name: 'Shell', exact: true }).click()
  await page.locator('aside[aria-label=Agents] [data-agent=s-work]').click()
  await nav('settings')
  await nav('board')
  await new Promise(r => setTimeout(r, 1600))
  await bar.getByRole('button', { name: 'Terminal' }).click()
  await panel.and(page.locator('.open')).waitFor()
  await until('the loop that ran while hidden', async () => /tick-1[\s\S]*tick-3/.test(await term.innerText()))
  await term.click()
  await page.keyboard.type('echo $PANEL in $(pwd)\n')
  await until('the same shell', async () => /kept-42 in \/tmp/.test(await term.innerText()))
  await page.keyboard.type('exit\n')
  await until('the panel gone', async () => (await panel.count()) === 0)
  await bar.getByRole('button', { name: 'Terminal' }).click()
  await term.click()
  await page.keyboard.type('echo fresh-$PANEL-$(pwd)\n')
  await until('a fresh shell', async () => (await term.innerText()).includes(`fresh--${home}`))
  await page.keyboard.type('exit\n')
  await until('the panel gone again', async () => (await panel.count()) === 0)
})

test('a click outside the terminal panel closes it and still acts, but its button, dialogs and the panel itself keep it open', async () => {
  const panel = page.getByTestId('terminal-panel')
  const term = page.getByTestId('panel-terminal')
  const bar = page.getByTestId('titlebar')
  const button = bar.getByRole('button', { name: 'Terminal' })
  const isOpen = () => panel.evaluate(el => el.classList.contains('open'))
  await nav('board')
  await page.keyboard.press('Control+Backquote')
  await panel.and(page.locator('.open')).waitFor()
  await term.click()
  assert.equal(await isOpen(), true)
  await nav('settings')
  await until('the panel closed by an outside click', async () => !(await isOpen()))
  await until('the click reaching the app', async () => (await bar.innerText()).includes('Settings'))
  await button.click()
  await panel.and(page.locator('.open')).waitFor()
  await button.click()
  await until('the button closing the panel', async () => !(await isOpen()))
  await button.click()
  await panel.and(page.locator('.open')).waitFor()
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Search or run' })
  await dialog.waitFor()
  await dialog.click()
  await t.escape()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await isOpen(), true)
  await term.click()
  await page.keyboard.type('exit\n')
  await until('the panel gone', async () => (await panel.count()) === 0)
})
