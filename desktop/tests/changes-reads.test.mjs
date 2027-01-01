import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chatIn, got, reply, said, uses } from '../../tests/e2e/chat-world.mjs'
import { changedRepo } from './changed-repo.mjs'
import { launch } from './harness.mjs'

const STEPS = ['lint', 'types', 'unit', 'api']
const ID = 's-done'
const repoOf = w => join(w.root, 'projects', 'api')
const talk = [said('Fix the login bug')]
const turn = (w, status, ...more) => {
  talk.push(...more)
  chatIn(w, { id: ID, job: 'job-done', folder: 'api', status, entries: talk })
}

let t
before(async () => {
  t = await launch({
    prepare: w => {
      w.box.settings({ 'general.agentView': 'chat' })
      changedRepo(repoOf(w))
      turn(w, 'busy')
    },
  })
})
after(async () => {
  await t?.close()
})

test('behind the chat, the changes are read when the agent stops and not on each step, and its tab opens fresh', async () => {
  const { w, page } = t
  const does = what => page.getByTestId('chat').locator('.chat-live').filter({ hasText: what }).waitFor()
  const reads = () => t.asked(`/v1/agents/${ID}/changes`)
  const counted = n => page.getByRole('tab', { name: new RegExp(`^Changes ?${n}$`) }).waitFor({ timeout: 5000 })

  await t.nav('session')
  await page.locator(`aside[aria-label=Agents] [data-agent=${ID}]`).click()
  await counted(2)
  await t.settled()
  const before = await reads()

  for (const step of STEPS) {
    turn(w, 'busy', uses(step, 'Bash', { command: `npm run ${step}` }))
    // ast-grep-ignore: await-in-loop
    await does(`npm run ${step}`)
    writeFileSync(join(repoOf(w), `${step}.txt`), step)
    turn(w, 'busy', got(step, 'ok'))
    // ast-grep-ignore: await-in-loop
    await does('Thinking…')
  }
  turn(w, 'idle', reply('Fixed.'))
  await counted(2 + STEPS.length)
  await t.settled()
  assert.equal((await reads()) - before, 1)

  writeFileSync(join(repoOf(w), 'mine.txt'), 'mine')
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await counted(3 + STEPS.length)
})

test('past 99 files, the Changes tab shows the exact count, in the session and on the Hub', async () => {
  const { w, page } = t
  for (let i = 0; i < 120; i++) writeFileSync(join(repoOf(w), `many-${i}.txt`), 'many')
  const total = (await t.d.get(`/v1/agents/${ID}/changes`)).body.files.length
  assert.ok(total >= 120, `${total} files`)
  const exact = where => where.getByRole('tab', { name: `Changes ${total}`, exact: true }).waitFor({ timeout: 5000 })

  await t.nav('session')
  await page.locator(`aside[aria-label=Agents] [data-agent=${ID}]`).click()
  await page.getByRole('tab', { name: /^Chat/ }).click()
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await exact(page)

  await t.nav('hub')
  await page.locator('.hub').getByRole('button', { name: /^Open login-bug/ }).first().click()
  await exact(page.locator('.hub-peek'))
})
