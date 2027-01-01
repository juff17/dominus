import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { commentSource, launch, until } from './harness.mjs'

const PUSH = '1001-push-gizmo'
const REPLY = '1002-reply-ci'
const COMMENT = '1007-comment-ci'
const AGAIN = '2001-push-again'
const TRIMMED = '2002-push-trimmed'
const RETRY = '2003-retry-gizmo'
const ALONE = '2004-reply-alone'
const RUN = 'gh/repos_jd_gizmo_actions_runs_601.json'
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
      const approvals = join(w.box.env.XDG_STATE_HOME, 'dominus', 'approvals')
      const push = JSON.parse(readFileSync(join(approvals, `${PUSH}.json`), 'utf8'))
      const put = p => writeFileSync(join(approvals, `${p.id}.json`), JSON.stringify({ ...push, at: push.at - 60_000, ...p }))
      const made = spawnSync('git', ['-C', push.worktree, 'push', '-q', 'origin', `${push.lease}:refs/heads/jd/again`], { encoding: 'utf8' })
      assert.equal(made.status, 0, made.stderr)
      put({ id: AGAIN, title: 'Push 2 commits to jd/again', local: push.local, branch: 'jd/again' })
      put({ id: TRIMMED, title: 'Push 2 trimmed commits' })
      writeFileSync(join(approvals, `${ALONE}.json`), JSON.stringify({ id: ALONE, kind: 'reply', status: 'pending', at: push.at, title: 'Reply to amy', body: 'Done.', claude_session: 's-perm', session: 's-perm' }))
      put({ id: RETRY, kind: 'retry', title: 'Retry build', key: 'retry:55', worktree: undefined, commits: undefined, pr: { ...push.pr, number: 77, key: 'github.com/jd/gizmo#77' }, job: { id: '55', name: 'build', run_id: '601' } })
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

afterEach(async () => {
  for (const f of [held, refused]) rmSync(f, { force: true })
  await t.app.evaluate(() => globalThis.releaseApprovals?.())
})

const rowOf = id => page.locator(`[data-proposal="${id}"]`)
const open = async id => {
  await rowOf(id).click()
  await until(`${id} open`, () => isOn(id))
}
const isOn = async id => (await rowOf(id).getAttribute('aria-current')) === 'page'
const bar = () => page.getByRole('toolbar', { name: 'Actions' })
const looksOf = row =>
  row.evaluate(el => {
    const grey = document.createElement('i')
    grey.className = 'sub'
    el.append(grey)
    const color = getComputedStyle(grey).color
    grey.remove()
    return { tone: el.querySelector('.glyph-box').dataset.tone, isGrey: getComputedStyle(el.querySelector('b')).color === color, shimmers: el.querySelector('.shimmer')?.innerText ?? null }
  })
const WAITING = { tone: 'warn', isGrey: false, shimmers: null }
const sending = shimmers => ({ tone: 'quiet', isGrey: true, shimmers })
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

const doubleClick = async (button, between) => {
  const middle = ({ x, y, width, height }) => [x + width / 2, y + height / 2]
  await page.mouse.click(...middle(await button.boundingBox()))
  const next = await between()
  if (next) await page.mouse.move(...middle(await next.boundingBox()))
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
}

const detailOf = async id => (await t.d.get(`/v1/proposals/${id}`)).body
const listed = async id => (await t.d.get('/v1/snapshot')).body.proposals.some(p => p.id === id)

test('Approve always asks first, then sends that and moves on', async () => {
  await t.nav('approvals')
  await open(REPLY)
  const calls = await holdApprove(LOST)
  await ready('Post')
  await t.more(/Approve always/)
  assert.match(await t.answer(false), /^Approve this and every reply like it/)
  assert.deepEqual([await calls.sent(), await isOn(REPLY)], [[], true], 'Cancel sends nothing')
  await t.more(/Approve always/)
  await t.answer()
  await until('the next one open', async () => !(await isOn(REPLY)))
  assert.match(await rowOf(REPLY).innerText(), /Posting…/)
  await calls.release()
  await t.toast().filter({ hasText: 'failed' }).waitFor()
  assert.deepEqual((await calls.sent()).map(x => x.body.always), [true])
})

test('the Hub and the agent’s work say one is being sent too', async () => {
  await t.nav('approvals')
  await open(ALONE)
  const calls = await holdApprove(LOST)
  await (await ready('Post')).click()
  await until('the next one open', async () => !(await isOn(ALONE)))
  await t.nav('hub')
  const hub = page.locator('[data-widget=approvals]')
  await hub.getByRole('button', { name: /· Posting…$/ }).waitFor()
  assert.equal(await hub.locator('.glyph.turns').count(), 1)
  await t.nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-perm]').click()
  const kid = page.locator(`[data-approval="${ALONE}"]`)
  await kid.locator('.shimmer').filter({ hasText: 'Posting…' }).waitFor()
  assert.equal(await kid.locator('.glyph.turns').count(), 1)
  await calls.release()
  await t.toast().filter({ hasText: 'failed' }).waitFor()
})

test('one another window already sends is said to be on its way, not to have failed', async () => {
  await t.nav('approvals')
  await open(AGAIN)
  const button = await ready('Push')
  writeFileSync(held, '')
  const calls = await holdApprove()
  await button.click()
  await until('the next one open', async () => !(await isOn(AGAIN)))
  assert.equal((await t.d.call('POST', `/v1/proposals/${AGAIN}/approve`, {})).status, 202)
  await calls.release()
  await t.toast().filter({ hasText: /Push 2 commits to jd\/again is already being sent/ }).waitFor()
  assert.equal(await t.toast().getByRole('button', { name: 'Show it' }).count(), 0)
  assert.match(await rowOf(AGAIN).innerText(), /Pushing…/)
  rmSync(held)
  await rowOf(AGAIN).waitFor({ state: 'detached' })
  assert.equal((await detailOf(AGAIN)).status, 'done')
})

test('a push with a commit unticked leaves the list for what was handed back', async () => {
  await t.nav('approvals')
  await open(TRIMMED)
  await page.getByRole('region', { name: 'Commits', exact: true }).getByRole('checkbox').first().uncheck()
  await (await ready('Push')).click()
  await rowOf(TRIMMED).waitFor({ state: 'detached' })
  await page.getByTestId('handed').filter({ hasText: /jd\/sync-retry|#77/ }).waitFor()
  assert.equal((await detailOf(TRIMMED)).status, 'handed')
})

test('one that waits to run comes back as failed when it fails later, and can be tried again', async () => {
  await t.nav('approvals')
  await open(RETRY)
  await (await ready('Retry')).click()
  await rowOf(RETRY).waitFor({ state: 'detached' })
  assert.equal((await detailOf(RETRY)).status, 'scheduled')
  t.w.forgeSays('gh/repos_jd_gizmo_actions_jobs_55_rerun.json.err', 'gh: no such job (HTTP 404)\n')
  t.w.forgeSays(RUN, { id: 601, status: 'completed' })
  await until('it to run and fail', () => listed(RETRY), 45_000)
  await until('why it failed', async () => /no such job|404|Not Found/i.test(await rowOf(RETRY).innerText()))
  await open(RETRY)
  await ready('Try again')
})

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
  assert.deepEqual(await looksOf(rowOf(PUSH)), WAITING)
  await (await ready('Push')).click()
  await until('the next one open', async () => !(await isOn(PUSH)) && (await page.getByTestId('proposal-title').count()) === 1)
  assert.ok(existsSync(held), 'the push still waits on the forge')
  await until('the row to say so', async () => /Pushing…/.test(await rowOf(PUSH).innerText()))
  assert.deepEqual([await looksOf(rowOf(PUSH)), await looksOf(rowOf(REPLY))], [sending('Pushing…'), WAITING])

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
  await until('the row to say it runs, not that it failed', async () => /Pushing…/.test(await rowOf(PUSH).innerText()))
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
  await until('the row to say it runs before the backend heard of it', async () => /Posting…/.test(await rowOf(REPLY).innerText()))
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
  await doubleClick(await ready('Post'), async () => {
    await until('the next one open', async () => !(await isOn(COMMENT)))
    return ready(/^(Post|Retry|Push)$/)
  })
  await t.painted()
  assert.equal((await calls.sent()).length, 1)
  await calls.release()
  await until('the failure told', async () => /failed/.test(await t.toast().innerText()))
})

const dismissAllBut = async kept => {
  const { proposals } = (await t.d.get('/v1/snapshot')).body
  await Promise.all(proposals.filter(x => x.id !== kept).map(x => t.d.call('DELETE', `/v1/proposals/${x.id}`)))
  await until('one left', async () => (await page.locator('[data-proposal]').count()) === 1)
}

test('the second click of a double-click on the last one never dismisses the note that opens', async () => {
  await t.nav('approvals')
  await dismissAllBut(REPLY)
  await open(REPLY)
  const calls = await holdApprove(LOST)
  await doubleClick(await ready('Post'), async () => {
    await page.getByTestId('note-detail').waitFor()
    return ready('Dismiss')
  })
  await t.painted()
  assert.equal(await t.asked('DELETE /v1/notes/'), 0)
  await calls.release()
  await t.toast().filter({ hasText: 'failed' }).waitFor()
  assert.equal((await calls.sent()).length, 1)
})

test('a double-click in the Hub’s panel never reaches what is behind it', async () => {
  await t.nav('hub')
  await page.locator('[data-widget=approvals]').getByRole('button', { name: /[Rr]eply/ }).first().click()
  const panel = page.locator('.hub-peek')
  const post = panel.getByRole('toolbar', { name: 'Actions' }).getByRole('button', { name: 'Post', exact: true })
  await post.and(page.locator(':enabled')).waitFor()
  await page.evaluate(() => {
    globalThis.clicks = []
    document.addEventListener('click', e => globalThis.clicks.push(e.detail))
  })
  const calls = await holdApprove(LOST)
  await doubleClick(post, () => panel.waitFor({ state: 'detached' }))
  assert.deepEqual(await page.evaluate(() => globalThis.clicks), [1])
  await calls.release()
  await t.toast().filter({ hasText: 'failed' }).waitFor()
  await page.locator('nav[aria-label=Dominus] [data-screen=hub]').click()
  assert.deepEqual(await page.evaluate(() => globalThis.clicks), [1, 1], 'the next click is heard again')
  assert.equal((await calls.sent()).length, 1)
})

test('with nothing else left, the screen says so, and the monitors’ list sends the same way', async () => {
  await t.nav('approvals')
  const { notes } = (await t.d.get('/v1/snapshot')).body
  await Promise.all(notes.map(n => t.d.call('DELETE', `/v1/notes/${n.file}`)))
  await t.nav('monitors')
  const calls = await holdApprove(LOST)
  const row = page.locator(`[data-ask="${REPLY}"]`)
  await row.getByRole('button', { name: /^Post:/ }).click()
  await until('its row to say it runs', async () => /Posting…/.test(await row.innerText()))
  assert.deepEqual(await looksOf(row), sending('Posting…'))
  assert.equal(await row.getByRole('button', { name: /^Post:/ }).isDisabled(), true)
  await calls.release()
  await t.toast().filter({ hasText: 'failed' }).waitFor()

  await t.nav('approvals')
  await open(REPLY)
  const second = await holdApprove()
  await (await ready('Post')).click()
  await page.getByText('Nothing else is waiting for you.').waitFor()
  assert.match(await rowOf(REPLY).innerText(), /Posting…/)
  await second.release()
  await rowOf(REPLY).waitFor({ state: 'detached' })
  await page.getByText('When an agent proposes a push, a reply or a job, it waits here.').waitFor()
})
