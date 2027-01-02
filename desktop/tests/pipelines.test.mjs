import assert from 'node:assert/strict'
import { appendFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, until } from './harness.mjs'
import { PROJECT, pullUrl, REPO_NAME } from '../../tests/fixtures/names.ts'

const PR = pullUrl(77)
const A = 'a'.repeat(40)
const C = 'c'.repeat(40)
const LINES = [
  `[watch] attached ${PR} "Retry the sync", branch jd/sync-retry -> main, head ${A}, remote origin, 0 open comment(s), polling every 60s`,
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
      const approvals = join(w.box.env.XDG_STATE_HOME, 'dominus', 'approvals')
      const pr = { key: 'github.com/jd/gizmo/pipelines/5', url: 'https://github.com/jd/gizmo/actions/runs/5', host: 'github.com', project: PROJECT, forge: 'github', repo: REPO_NAME, ref: 'run #5', isPipeline: true }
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
  assert.match(await card('PR checks').innerText(), /3\/3[\s\S]*All passed/)
  assert.equal(await page.locator('section[aria-label="To approve"]').getByText('Deploy').count(), 0)
  assert.match(await page.locator(`[data-family="${PR}"] header`).innerText(), /merged/)
  await page.getByRole('button', { name: 'Show Events' }).scrollIntoViewIfNeeded()
  await shot('pipelines')
})

test('the event history holds its ring still: it tells what happened before', async () => {
  await page.getByRole('button', { name: 'Show Events' }).click()
  const ring = page.getByRole('region', { name: 'Events' }).locator('.glyph.turns')
  await ring.first().waitFor()
  assert.deepEqual(await ring.evaluateAll(all => all.map(x => getComputedStyle(x).animationName)), ['none'])
})

test('a monitor’s pipelines are plain rows: a wheel, how it stands, and nothing to open', async () => {
  const main = card('main after the merge')
  assert.equal(await main.getByRole('img', { name: '2 passed, 1 waits for you' }).count(), 1)
  assert.equal(await section().locator('[aria-expanded]').count(), 0)
})

test('Monitors › Pipelines lists the kinds that are ticked, and reads one just ticked by itself', async () => {
  await nav('monitors')
  await t.view('Pipelines').click()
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

test('Monitors › Pipelines: a pipeline has its number, and its jobs open with their log beside the list', async () => {
  await page.getByRole('group', { name: 'Show' }).getByLabel('Started by you').check()
  const row = page.locator('section[aria-label="Started by you"] [data-pipeline]').filter({ hasText: 'v2.14.0' })
  await row.waitFor()
  assert.match(await row.innerText(), /3\/6[\s\S]*deploy:prod-1 and 1 more wait for you[\s\S]*#4512/)
  await shot('pipelines-rows')
  await row.getByRole('button', { name: /^Jobs of/ }).click()
  const jobs = page.locator('[data-pipeline-jobs="gl:gitlab.example.com:platform/api:4512"]')
  const deploy = jobs.getByRole('region', { name: 'deploy:prod-1' })
  await deploy.waitFor()
  await jobs.getByRole('button', { name: 'scan, passed' }).click()
  assert.equal(await jobs.locator('[data-job="deploy:prod-1"]').getByRole('button', { name: 'Run deploy:prod-1' }).count(), 1, 'its button stays when another job is shown')
  await jobs.getByRole('log').getByText('ERROR: Job failed: exit code 1').waitFor()
  await shot('pipelines-jobs')
})

test('a production job asks once more, and No leaves it waiting', async () => {
  const jobs = page.locator('[data-pipeline-jobs]')
  await page.locator('[data-pipeline]').filter({ hasText: 'v2.14.0' }).locator('.pipe-row').getByRole('button', { name: 'Run', exact: true }).click()
  const deploy = jobs.getByRole('region', { name: 'deploy:prod-1' })
  await deploy.getByText('Run on production?').waitFor()
  await shot('pipelines-jobs-ask')
  const played = () => t.w.calls('forge-calls').filter(c => JSON.stringify(c).includes('/play')).length
  await deploy.getByRole('button', { name: 'No' }).click()
  assert.equal(played(), 0)
  await deploy.getByRole('button', { name: 'Run deploy:prod-1' }).click()
  await deploy.getByRole('button', { name: 'Run it' }).click()
  await until('the job played', async () => played() === 1)
})
