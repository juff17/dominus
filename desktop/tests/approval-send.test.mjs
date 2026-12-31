import assert from 'node:assert/strict'
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { commentSource, launch, until } from './harness.mjs'

const PUSH = '1001-push-gizmo'
const REPLY = '1002-reply-ci'
const COMMENT = '1007-comment-ci'
const LOST = { status: 0, type: '', body: { title: 'socket hang up' } }

let t
let page
let held
let refused

before(async () => {
  t = await launch({
    prepare: w => {
      held = join(w.root, 'push-is-held')
      refused = join(w.root, 'push-is-refused')
      const hook = join(w.origin, 'hooks', 'pre-receive')
      writeFileSync(hook, `#!/bin/sh\nwhile [ -e "${held}" ]; do sleep 0.05; done\n[ ! -e "${refused}" ] || { echo "the branch is protected" >&2; exit 1; }\n`)
      chmodSync(hook, 0o755)
    },
  })
  ;({ page } = t)
  await t.d.call('PATCH', '/v1/settings', { 'approvals.requireViewed': false })
})

after(async () => {
  for (const f of [held, refused]) if (f) rmSync(f, { force: true })
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

const rowOf = id => page.locator(`[data-proposal="${id}"]`)
const open = async id => {
  await rowOf(id).click()
  await until(`${id} open`, () => isOn(id))
}
const isOn = async id => (await rowOf(id).getAttribute('aria-current')) === 'page'
const bar = () => page.getByRole('toolbar', { name: 'Actions' })
const ready = async name => {
  const b = bar().getByRole('button', { name, exact: true })
  await b.and(page.locator(':enabled')).waitFor()
  return b
}

async function holdApprove(reply) {
  await t.app.evaluate(({ ipcMain }, answer) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    globalThis.approvals = []
    const wait = new Promise(resolve => {
      globalThis.releaseApprovals = () => {
        handlers.set('api:call', real)
        resolve()
      }
    })
    handlers.set('api:call', async (e, method, path, body, ...rest) => {
      if (!/\/approve\?/.test(path)) return real(e, method, path, body, ...rest)
      globalThis.approvals.push({ path, body })
      await wait
      return answer ?? real(e, method, path, body, ...rest)
    })
  }, reply)
  return { release: () => t.app.evaluate(() => globalThis.releaseApprovals()), sent: () => t.app.evaluate(() => globalThis.approvals) }
}

test('a commit you unticked stays so after a failure', async () => {
  await t.nav('approvals')
  await open(PUSH)
  const commits = page.getByRole('region', { name: 'Commits', exact: true }).getByRole('checkbox')
  await commits.first().uncheck()
  const calls = await holdApprove(LOST)
  await (await ready('Push')).click()
  await until('the next one open', async () => !(await isOn(PUSH)))
  await calls.release()
  await t.toast().filter({ hasText: 'failed' }).waitFor()
  assert.deepEqual((await calls.sent()).map(x => x.body.drop), [[t.w.shas.head]])
  await open(PUSH)
  await ready('Push')
  assert.deepEqual([await commits.first().isChecked(), await commits.last().isChecked()], [false, true])
  await commits.first().check()
})

test('Approve moves on at once, is never sent twice, and a failure is told by name with a way back', async () => {
  await t.nav('approvals')
  writeFileSync(held, '')
  writeFileSync(refused, '')
  await open(PUSH)
  await (await ready('Push')).click()
  await until('the next one open', async () => !(await isOn(PUSH)) && (await page.getByTestId('proposal-title').count()) === 1)
  assert.ok(existsSync(held), 'the push still waits on the forge')
  await until('the row to say so', async () => /running…/.test(await rowOf(PUSH).innerText()))

  await open(PUSH)
  assert.equal(await bar().getByRole('button', { name: 'Pushing…' }).isDisabled(), true)
  assert.equal(await bar().getByRole('button', { name: 'Reject' }).isDisabled(), true)
  assert.equal(await t.asked(`/v1/proposals/${PUSH}/approve`), 1)

  await open(REPLY)
  rmSync(held)
  const toast = t.toast()
  await toast.filter({ hasText: /^jd\/sync-retry · Push 2 commits to jd\/sync-retry failed: .*the branch is protected/ }).waitFor()
  assert.equal(await isOn(REPLY), true, 'the user stays where they are')
  assert.match(await rowOf(PUSH).innerText(), /protected/)
  await toast.getByRole('button', { name: 'Show it' }).click()
  await until('back on the push', () => isOn(PUSH))
  await page.locator('.banner').filter({ hasText: 'This failed' }).waitFor()

  rmSync(refused)
  writeFileSync(held, '')
  await (await ready('Try again')).click()
  await until('Try again moves on too', async () => !(await isOn(PUSH)))
  await until('the row to say it runs, not that it failed', async () => /running…/.test(await rowOf(PUSH).innerText()))
  await open(COMMENT)
  rmSync(held)
  await rowOf(PUSH).waitFor({ state: 'detached' })
  assert.equal(await isOn(COMMENT), true, 'the user stays where they are')
  assert.equal(await t.asked(`/v1/proposals/${PUSH}/approve`), 2)
})

test('a lost connection keeps what was typed, and says it may have gone out', async () => {
  await t.nav('approvals')
  await open(REPLY)
  await (await commentSource(page)).fill('My own words')
  const calls = await holdApprove(LOST)
  await (await ready('Post')).click()
  await until('the next one open', async () => !(await isOn(REPLY)))
  await until('the row to say it runs before the backend heard of it', async () => /running…/.test(await rowOf(REPLY).innerText()))
  await open(REPLY)
  assert.equal(await bar().getByRole('button', { name: 'Posting…' }).isDisabled(), true)
  await calls.release()
  await t.toast().filter({ hasText: /Cache the image per branch · Reply failed: socket hang up\. It may have gone out/ }).waitFor()
  await ready('Post')
  assert.equal(await (await commentSource(page)).inputValue(), 'My own words')
  const sent = await calls.sent()
  assert.deepEqual(sent.map(x => x.body.body), ['My own words'])
})

test('a double-click approves one, not the next one too', async () => {
  await t.nav('approvals')
  await open(COMMENT)
  const calls = await holdApprove(LOST)
  await (await ready('Post')).click({ clickCount: 2, delay: 40 })
  await until('the next one open', async () => !(await isOn(COMMENT)))
  await ready(/^(Post|Retry|Push)$/)
  assert.equal((await calls.sent()).length, 1)
  await calls.release()
  await until('the failure told', async () => /failed/.test(await t.toast().innerText()))
})

test('with nothing else left, the screen says so, and the monitors’ list sends the same way', async () => {
  await t.nav('approvals')
  const { proposals, notes } = (await t.d.get('/v1/snapshot')).body
  await Promise.all(proposals.filter(x => x.id !== REPLY).map(x => t.d.call('DELETE', `/v1/proposals/${x.id}`)))
  await until('one left', async () => (await page.locator('[data-proposal]').count()) === 1)
  await Promise.all(notes.map(n => t.d.call('DELETE', `/v1/notes/${n.file}`)))
  await t.nav('monitors')
  const calls = await holdApprove(LOST)
  const row = page.locator(`[data-ask="${REPLY}"]`)
  await row.getByRole('button', { name: /^Post:/ }).click()
  await until('its row to say it runs', async () => /running…/.test(await row.innerText()))
  assert.equal(await row.getByRole('button', { name: /^Post:/ }).isDisabled(), true)
  await calls.release()
  await t.toast().filter({ hasText: 'failed' }).waitFor()

  await t.nav('approvals')
  await open(REPLY)
  const second = await holdApprove()
  await (await ready('Post')).click()
  await page.getByText('Nothing else is waiting for you.').waitFor()
  assert.match(await rowOf(REPLY).innerText(), /running…/)
  await second.release()
  await rowOf(REPLY).waitFor({ state: 'detached' })
  await page.getByText('When an agent proposes a push, a reply or a job, it waits here.').waitFor()
})
