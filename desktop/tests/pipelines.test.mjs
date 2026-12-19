import assert from 'node:assert/strict'
import { appendFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch } from './harness.mjs'

const PR = 'https://github.com/jl/gad/pull/77'
const A = 'a'.repeat(40)
const C = 'c'.repeat(40)
const LINES = [
  `[watch] attached ${PR} "Retry the sync", branch jl/sync-retry -> main, head ${A}, remote origin, 0 open comment(s), polling every 60s`,
  '[pipeline] passed for aaaaaaaa in 5m, 0 of 3 checks failed | lint ✓ · unit ✓ · e2e ✓',
  `[merged] ${PR}`,
  '[after] following main for cccccccc until it finishes',
  '[stage] build passed for cccccccc | build ✓ · staging ⏳ · production',
  '[manual] production (stage production) is waiting for someone to run it id=9 https://ci.example.com/9 | build ✓ · staging ✓ · production ⏸',
]

let page
let shot
let nav
let t

before(async () => {
  t = await launch({
    prepare: w => {
      const projects = join(w.box.claude, 'projects')
      const file = readdirSync(projects, { recursive: true }).map(String).find(f => f.endsWith('s-mon.jsonl'))
      const at = new Date(Date.now() - 60_000).toISOString()
      const content = `<task-notification>\n<task-id>t1</task-id>\n<summary>Monitor event: "PR #77 pipeline"</summary>\n<event>${LINES.join('\n').replaceAll('>', '&gt;')}</event>\n</task-notification>`
      appendFileSync(join(projects, file), `${JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content } })}\n`)
      const approvals = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'approvals')
      const pr = { key: 'github.com/jl/gad/pipelines/5', url: 'https://github.com/jl/gad/actions/runs/5', host: 'github.com', project: 'jl/gad', forge: 'github', repo: 'gad', ref: 'run #5', isPipeline: true }
      writeFileSync(join(approvals, '1010-deploy.json'), JSON.stringify({ status: 'pending', session: 's-mon', claude_session: 's-mon', id: '1010-deploy', kind: 'deploy', at: Date.now() - 60_000, title: 'run #5 · Deploy: production', subject: 'run #5', action: 'Deploy', detail: 'production', pr, job: { id: '9', name: 'production', sha: C } }))
    },
  })
  ;({ page, shot, nav } = t)
  await nav('monitors')
  await page.locator('[aria-label="Running monitors"] [data-monitor="s-mon:t1"]').click()
  await section().waitFor()
})

after(async () => {
  await t?.close()
})

const section = () => page.locator('aside[aria-label="Selected monitor"] section[aria-label=Pipelines]')
const card = name => section().getByRole('article', { name })

test('a monitor shows the pipeline on main after the merge above the PR’s own, with its deployment in it', async () => {
  const main = card('main after the merge')
  assert.match(await main.innerText(), /production waits for you/)
  assert.equal(await page.locator('[data-ask="1010-deploy"]').count(), 1)
  assert.deepEqual(await section().getByRole('article').evaluateAll(all => all.map(a => a.getAttribute('aria-label'))), ['main after the merge', 'PR checks'])
  assert.match(await card('PR checks').innerText(), /all 3 passed/)
  assert.equal(await page.locator('section[aria-label="Waiting for you"]').getByText('Deploy').count(), 0)
  assert.match(await page.locator(`[data-family="${PR}"] header`).innerText(), /merged/)
  await page.locator('section[aria-label=Events]').scrollIntoViewIfNeeded()
  await shot('pipelines')
})

test('pipelines start folded, and the section folds to one line that keeps the deployment and stays folded', async () => {
  const head = card('main after the merge').locator('.pipe-head')
  const checks = card('main after the merge').getByRole('listitem')
  assert.equal(await checks.count(), 0)
  assert.equal(await card('PR checks').getByRole('listitem').count(), 0)
  await head.click()
  assert.equal(await checks.count(), 3)
  await card('PR checks').locator('.pipe-head').click()
  assert.equal(await card('PR checks').getByRole('listitem').count(), 3)
  const fold = section().getByRole('button', { name: /^.? ?Pipelines/ })
  await fold.click()
  assert.equal(await section().getByRole('article').count(), 0)
  assert.match(await section().innerText(), /main after the merge · production waits for you/)
  await shot('pipelines-folded')
  await nav('board')
  await nav('monitors')
  await page.locator('[aria-label="Running monitors"] [data-monitor="s-mon:t1"]').click()
  assert.equal(await fold.getAttribute('aria-expanded'), 'false')
  await fold.click()
  assert.equal(await checks.count(), 0)
})

test('Monitors › Pipelines lists the kinds that are ticked, and reads one just ticked by itself', async () => {
  await nav('monitors')
  await page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'Pipelines' }).click()
  await page.getByRole('button', { name: 'Refresh' }).click()
  const kinds = page.getByRole('group', { name: 'Show' })
  const list = name => page.locator(`section[aria-label="${name}"]`)
  await list('Your PRs').waitFor()
  assert.deepEqual(await kinds.locator('input:checked').evaluateAll(all => all.map(i => i.parentElement.textContent)), ['Your PRs', 'PRs you review', 'Started by you'])
  assert.match(await list('Started by you').innerText(), /v2\.14\.0/)
  assert.equal(await list('Branches and tags').count(), 0)
  await shot('pipelines-show')
  await kinds.getByLabel('Started by you').uncheck()
  await list('Started by you').waitFor({ state: 'detached' })
  await kinds.getByLabel('Branches and tags').check()
  await list('Branches and tags').locator('[data-pipeline]').first().waitFor()
})
