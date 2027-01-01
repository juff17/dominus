import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { commentSource, launch, until } from './harness.mjs'
import { PROJECT, pullUrl, REPO_NAME } from '../../tests/fixtures/names.ts'

const MARKED = '**Saved in `lib/run.js`.**\n\n- [x] tested\n\n<details><summary>More</summary>\n\n~~Old~~ way\n\n</details>'

let t

before(async () => {
  t = await launch({
    prepare: w => {
      const state = join(w.env.XDG_STATE_HOME, 'agent-hub')
      mkdirSync(state, { recursive: true })
      const work = { repo: REPO_NAME, forge: 'github', mr: null, ticket: '', branch: 'x', base: 'main', worktree: '', agent: 'parser' }
      const settled = (id, kind) => ({ id, kind, outcome: 'done', by: 'user', proposedAt: Date.now() - 120_000, settledAt: Date.now() - 60_000, title: `Settled ${kind}`, message: '', url: '', body: MARKED, isEdited: false, thread: null, commits: [], agentId: null, work })
      writeFileSync(join(state, 'approval-history.json'), JSON.stringify({ v: 1, approvals: [settled('h1', 'general'), ...Array.from({ length: 250 }, (_, i) => ({ ...settled(`old${i}`, 'push'), title: `Old push ${i}`, settledAt: Date.now() - 100 * 24 * 3600_000 - i, work: { ...work, branch: `old-${i}` } }))] }))
    },
  })
})

after(async () => {
  await t?.close()
})

async function propose(id, more) {
  const approvals = join(t.w.box.env.XDG_STATE_HOME, 'dominus', 'approvals')
  const push = JSON.parse(readFileSync(join(approvals, '1001-push-gizmo.json'), 'utf8'))
  const { lease, head } = push
  writeFileSync(join(approvals, `${id}.json`), JSON.stringify({ ...push, id, at: Date.now(), body: 'Retries three times.\n\nA new line.', body_was: 'Retries three times.\n\nA line that goes.', ...more({ lease, head }) }))
  await t.nav('approvals')
  await t.page.locator(`[data-proposal="${id}"]`).click()
  const description = t.page.getByRole('region', { name: 'Description' })
  await description.getByText('New description').waitFor()
  return description
}

test('approvals: a push that updates the description shows what it adds and what it takes out', async () => {
  const description = await propose('2001-push-gizmo', () => ({}))
  assert.equal(await description.locator('.diff-add').innerText(), 'A new line.')
  assert.equal(await description.locator('.diff-del').innerText(), 'A line that goes.')
  await t.page.getByRole('region', { name: 'Commits' }).waitFor()
  await description.getByText('Markdown', { exact: true }).click()
  const text = description.getByRole('textbox', { name: 'Body' })
  assert.equal(await text.inputValue(), 'Retries three times.\n\nA new line.')
  assert.notEqual(await text.getAttribute('readonly'), null)
})

test('approvals: a description alone shows no empty commits or files, and can be approved', async () => {
  await propose('2002-push-gizmo', ({ head }) => ({ lease: head, commits: [] }))
  const push = t.page.getByRole('button', { name: 'Push', exact: true })
  await push.and(t.page.locator(':enabled')).waitFor()
  assert.equal(await t.page.getByRole('region', { name: 'Commits' }).count(), 0)
  assert.equal(await t.page.getByRole('region', { name: 'Diff' }).count(), 0)
})

async function shows(comment) {
  await comment.waitFor()
  assert.equal(await comment.locator('b').first().innerText(), 'Saved in lib/run.js.')
  assert.equal(await comment.locator('b code').innerText(), 'lib/run.js')
  assert.equal(await comment.getByRole('img', { name: 'Done' }).count(), 1)
}

test('approvals: a comment shows formatted, and its Markdown can be edited', async () => {
  const id = '2003-general-gizmo'
  const pr = { key: 'github.com/jd/gizmo#77', url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' }
  writeFileSync(join(t.w.box.env.XDG_STATE_HOME, 'dominus', 'approvals', `${id}.json`), JSON.stringify({ id, kind: 'general', status: 'pending', at: Date.now(), title: 'Comment on the PR', claude_session: 's-mon', session: 's-mon', key: 'general:0123456789ab', pr, body: MARKED, where: 'gizmo #77' }))
  await t.nav('approvals')
  await t.page.locator(`[data-proposal="${id}"]`).click()
  const comment = t.page.getByRole('article', { name: 'Comment' })
  await shows(comment)
  assert.equal(await comment.locator('s').innerText(), 'Old')
  assert.doesNotMatch(await comment.innerText(), /<details>|\*\*|~~/)
  await (await commentSource(t.page)).fill('Now *this*.')
  await t.page.getByRole('region', { name: 'Comment', exact: true }).getByText('Preview', { exact: true }).click()
  assert.equal(await comment.locator('i').innerText(), 'this')
})

test('approvals: a note shown because nothing else waits stays when a proposal arrives', async () => {
  const approvals = join(t.w.box.env.XDG_STATE_HOME, 'dominus', 'approvals')
  const retry = JSON.parse(readFileSync(join(approvals, '1003-retry.json'), 'utf8'))
  const { proposals } = (await t.d.get('/v1/proposals')).body
  await Promise.all(proposals.map(p => t.d.call('DELETE', `/v1/proposals/${p.id}`)))
  await until('Approvals to hold no proposal', async () => (await t.page.locator('[data-proposal]').count()) === 0)
  await t.nav('board')
  await t.nav('approvals')
  const note = t.page.getByTestId('note-detail')
  await note.waitFor()
  writeFileSync(join(approvals, '2009-retry.json'), JSON.stringify({ ...retry, id: '2009-retry', at: Date.now() }))
  await t.page.locator('[data-proposal="2009-retry"]').waitFor()
  assert.equal(await note.getByRole('button', { name: 'Dismiss', exact: true }).count(), 1)
  assert.equal(await t.page.getByTestId('proposal-title').count(), 0)
})

test('approvals: what was posted shows formatted in the history', async () => {
  await t.nav('approvals')
  await t.page.getByRole('tablist', { name: 'Approval views' }).getByText('History').click()
  await shows(t.page.getByTestId('settled-body'))
})

test('approvals: the history brings what is older as it is scrolled, a page at a time, to the very first', async () => {
  await t.nav('approvals')
  await t.page.getByRole('tablist', { name: 'Approval views' }).getByText('History').click()
  const rows = t.page.locator('[data-timeline]')
  await until('the first page', async () => (await rows.count()) >= 100)
  assert.ok((await rows.count()) < 250, 'everything was read at once')
  await until('the oldest', async () => {
    await rows.last().scrollIntoViewIfNeeded()
    return (await t.page.locator('[data-timeline$="branch:old-249"]').count()) === 1
  })
  const names = await rows.evaluateAll(all => all.map(x => x.getAttribute('data-timeline')))
  assert.equal(new Set(names).size, names.length)
  await t.page.getByLabel('Filter history').fill('old push 249')
  await until('only what matches', async () => (await rows.count()) === 1)
})
