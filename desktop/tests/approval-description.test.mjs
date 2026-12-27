import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './harness.mjs'

let t

before(async () => {
  t = await launch()
})

after(async () => {
  await t?.close()
})

async function propose(id, more) {
  const approvals = join(t.w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'approvals')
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
