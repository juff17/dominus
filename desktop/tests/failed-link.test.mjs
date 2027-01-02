import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { stays } from '../../tests/stays.ts'
import { launch, until } from './harness.mjs'

const URL_CLICKED = 'https://example.com/retries'
const MESSAGE = 'Test Browser couldn’t start, so the link didn’t open.'

let t
let opened
let isBroken
before(async () => {
  t = await launch({
    env: { XDG_CURRENT_DESKTOP: 'KDE' },
    prepare: w => {
      opened = join(w.root, 'opened')
      isBroken = join(w.root, 'browser-broken')
      const program = (name, body) => writeFileSync(join(w.bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      program('gdbus', `echo "([],)"`)
      program('xdg-mime', 'echo test-browser.desktop')
      program('xdg-open', `echo "$1" >> "${opened}"`)
      program('journalctl', `[ -e "${isBroken}" ] || exit 0\nprintf '{"USER_UNIT":"app-test\\\\\\\\x2dbrowser@1f.service","UNIT_RESULT":"exit-code","__REALTIME_TIMESTAMP":"%s"}\\n' "$(date +%s%6N)"`)
      w.box.write('home/.local/share/applications/test-browser.desktop', '[Desktop Entry]\nName=Test Browser\n')
    },
  })
  await t.nav('approvals')
  await t.page.locator('[data-proposal="1006-comment-gizmo"]').click()
})
after(() => t?.close())

const link = () => t.page.getByTestId('comment-context').getByRole('link', { name: URL_CLICKED })
const toast = () => t.page.getByTestId('toast')
const opens = () => (existsSync(opened) ? readFileSync(opened, 'utf8').trim().split('\n') : [])

test('a link the browser opens says nothing', async () => {
  await link().click()
  await until('the browser to be asked', () => opens().length === 1)
  await stays('no message', async () => !(await toast().count()), 1000)
})

for (const button of ['left', 'middle'])
  test(`a ${button} click says so when the browser can’t start`, async () => {
    rmSync(opened, { force: true })
    writeFileSync(isBroken, '')
    await link().click({ button })
    await toast().filter({ hasText: MESSAGE }).waitFor()
    assert.deepEqual(opens(), [URL_CLICKED])
    await t.shot(`failed-link-${button}`)
    await t.page.reload()
    await t.nav('approvals')
    await t.page.locator('[data-proposal="1006-comment-gizmo"]').click()
    assert.equal(await toast().count(), 0)
  })

test('the message closes at once from its Dismiss button', async () => {
  rmSync(opened, { force: true })
  writeFileSync(isBroken, '')
  await link().click()
  await toast().filter({ hasText: MESSAGE }).waitFor()
  await toast().getByRole('button', { name: 'Dismiss' }).click()
  await toast().waitFor({ state: 'detached', timeout: 1000 })
  assert.ok(await link().isVisible())
})

test('with toast notifications turned off, no message shows', async () => {
  await t.settled()
  const reads = await t.heard('GET /v1/settings')
  await t.d.call('PATCH', '/v1/settings', { 'general.toasts': false })
  await until('the app to read the setting', async () => (await t.heard('GET /v1/settings')) > reads)
  await t.painted()
  rmSync(opened, { force: true })
  writeFileSync(isBroken, '')
  await link().click()
  await until('the browser to be asked', () => opens().length === 1)
  await stays('no message', async () => !(await toast().count()), 3000)
  await t.d.call('PATCH', '/v1/settings', { 'general.toasts': true })
})
