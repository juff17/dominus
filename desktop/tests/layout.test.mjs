import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { CHOICES, chatIn, parserTalk, uses } from '../../tests/e2e/chat-world.mjs'
import { changedRepo } from './changed-repo.mjs'
import { commentSource, launch, until } from './harness.mjs'
import { SIZES, measure } from './measure.mjs'

let t
let page

const LONG = 'Investigate why the nightly reconciliation job for the payments ledger drops rows when the upstream export arrives late and retries twice'

const LONG_COMMAND = `npm test -- checkout --reporter=spec --grep='${LONG}'`

const problems = []

async function check(where) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  for (const p of await page.evaluate(measure)) problems.push(`${where}: ${p}`)
}

async function resize(width, height) {
  await t.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await until(`a ${width}×${height} window`, async () => {
    const [w, h] = await page.evaluate(() => [innerWidth, innerHeight])
    return w === width && h === height
  })
  await t.drawn()
}

const showAs = view => t.d.call('PATCH', '/v1/settings', { 'general.agentView': view })

const sidebar = () => page.locator('nav[aria-label=Dominus]').evaluate(n => n.getBoundingClientRect().width)
async function setSidebar(open) {
  if ((await sidebar()) > 64 === open) return
  await page.getByRole('button', { name: open ? 'Expand sidebar' : 'Collapse sidebar' }).click()
  await until('the sidebar', async () => ((await sidebar()) > 64) === open)
  await page.locator('nav[aria-label=Dominus]').evaluate(n => Promise.allSettled(n.getAnimations().map(a => a.finished)))
}

const STATES = [
  ['board, lanes', async () => t.nav('board')],
  [
    'board, list',
    async () => {
      await t.nav('board')
      await page.getByRole('radio', { name: 'List' }).click()
    },
  ],
  [
    'board, working card tooltip',
    async () => {
      await t.nav('board')
      await page.getByRole('radio', { name: 'Lanes' }).click()
      await page.locator('section[aria-label=Working] [data-agent=s-work]').hover()
      await page.getByRole('tooltip').waitFor()
    },
    { hover: true },
  ],
  [
    'session, chat with a permission prompt',
    async () => {
      await showAs('chat')
      await page.mouse.move(1, 1)
      await t.nav('board')
      await page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
      await page.getByTestId('chat').getByRole('region', { name: 'Permission' }).waitFor()
    },
  ],
  [
    'session, chat with its skills open',
    async () => {
      await page.getByRole('textbox', { name: 'Message flaky-test' }).fill('/')
      await page.getByRole('listbox', { name: 'Skills and commands' }).getByRole('option').first().waitFor()
    },
  ],
  [
    'session, terminal',
    async () => {
      await page.getByRole('textbox', { name: 'Message flaky-test' }).fill('')
      await showAs('terminal')
      await page.mouse.move(1, 1)
      await t.nav('board')
      await page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
      await page.getByTestId('terminal').waitFor()
    },
  ],
  [
    'session, changes',
    async () => {
      await page.getByRole('tab', { name: /^Changes/ }).click()
      await page.getByTestId('diff-body').locator('.cd-pair, .cd-line').first().waitFor()
    },
  ],
  [
    'session, changes, compare against',
    async () => {
      await page.getByTestId('changes').getByRole('button', { name: /^Compare/ }).click()
      await page.getByRole('menu', { name: 'Compare against' }).waitFor()
    },
  ],
  [
    'session, changes, a note',
    async () => {
      await page.keyboard.press('Escape')
      await page.getByTestId('diff-body').locator('.cd-add').first().hover()
      await page.getByRole('button', { name: /^Note to flaky-test on line/ }).first().click()
      await page.locator('form[aria-label^="Note to flaky-test"]').waitFor()
    },
  ],
  [
    'session of the long-named agent',
    async () => {
      await setSidebar(true)
      await page.locator('aside[aria-label=Agents] button').filter({ hasText: 'investigate' }).first().click()
      await page.getByTestId('session-title').waitFor()
    },
  ],
  [
    'session, details',
    async () => {
      const details = page.getByRole('button', { name: 'Details' })
      if (await details.isVisible()) await details.click()
      await page.locator('aside[aria-label=Inspector]').waitFor()
    },
  ],
  ['monitors, running', async () => (await t.nav('monitors'), page.locator('[data-monitor="s-mon:t1"]').first().click())],
  [
    'monitors, PRs with the attach drawer',
    async () => {
      await t.view('PRs').click()
      await page.getByRole('button', { name: 'Refresh' }).click()
      const row = page.locator('tr[data-pr="https://github.com/jd/dot-demo/pull/44"]')
      await row.waitFor()
      if (!(await row.locator('input[type=checkbox]').isChecked())) await row.locator('input[type=checkbox]').check()
      await page.locator('aside[aria-label="Add a monitor"]').waitFor()
    },
  ],
  [
    'monitors, pipelines',
    async () => {
      await t.view('Pipelines').click()
      await page.getByRole('button', { name: 'Refresh' }).click()
      await page.getByRole('button', { name: /^Jobs of/ }).first().click()
      await page.locator('[data-pipeline-jobs] [data-job]').first().waitFor()
    },
  ],
  [
    'approvals, a push and its diff',
    async () => {
      await t.nav('approvals')
      await page.locator('[data-proposal="1001-push-gizmo"]').click()
      await page.getByTestId('diff').first().waitFor()
    },
  ],
  [
    'approvals, a reply',
    async () => {
      await page.locator('[data-proposal="1002-reply-ci"]').click()
      await (await commentSource(page)).waitFor()
    },
  ],
  [
    'approvals, a review comment',
    async () => {
      await page.locator('[data-proposal="1007-comment-ci"]').click()
      await page.getByTestId('comment-place').waitFor()
    },
  ],
  [
    'tickets, with a ticket open',
    async () => {
      await t.nav('tickets')
      await page.locator('[data-ticket=ENG-1]').click()
      await page.locator('aside[aria-label=ENG-1]').getByRole('article', { name: 'Description' }).waitFor()
    },
  ],
  [
    'tickets, board picker',
    async () => {
      await page.locator('aside[aria-label=ENG-1]').getByRole('button', { name: 'Close' }).click()
      await page.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: 'Choose a board' }).click()
      await page.getByRole('dialog', { name: 'Choose a board' }).waitFor()
    },
  ],
  [
    'todo, with the hand-off bar',
    async () => {
      await t.escape()
      await t.nav('todo')
      await page.locator('[data-todo=a1]').getByRole('checkbox').check()
      await page.locator('[aria-label="Hand off"]').waitFor()
    },
  ],
  ['diagrams', async () => (await t.nav('diagrams'), page.getByTestId('diagram-image').waitFor())],
  ['settings', async () => (await t.nav('settings'), page.locator('[data-setting]').first().waitFor())],
  [
    'settings, every section',
    async () => {
      for (const s of await page.locator('[data-section]').all()) {
        await s.click()
        await check(`settings › ${await s.innerText()}`)
      }
    },
  ],
  [
    'new agent dialog',
    async () => {
      await page.locator('nav[aria-label=Dominus]').getByRole('button', { name: 'New agent' }).click()
      await page.getByRole('dialog', { name: 'New agent' }).waitFor()
      await page.getByLabel('Task').fill(LONG)
    },
  ],
  [
    'editing the pages, two under More pages',
    async () => {
      await t.escape()
      await setSidebar(true)
      await page.getByRole('button', { name: 'Edit pages' }).click()
      await page.getByRole('button', { name: 'Remove Automations' }).click()
      await page.getByRole('button', { name: 'Remove Diagrams' }).click()
    },
  ],
  [
    'editing the pages, none under More pages',
    async () => {
      await setSidebar(true)
      await page.getByRole('button', { name: 'Edit pages' }).click()
      await page.getByRole('button', { name: 'Add Automations' }).click()
      await page.getByRole('button', { name: 'Add Diagrams' }).click()
    },
  ],
  [
    'palette',
    async () => {
      await t.escape()
      await page.keyboard.press('Control+k')
      await page.getByRole('dialog', { name: 'Search or run' }).waitFor()
    },
  ],
]

const reason = e => {
  const lines = String(e).split('\n').map(l => l.trim()).filter(Boolean)
  return [lines[0], ...lines.slice(1).filter(l => /intercepts|not visible|not enabled|outside|waiting for/.test(l)).slice(-2)].join(' / ')
}

const only = process.env.LAYOUT_SIZES?.split(',').map(s => s.split('x').map(Number))
const sizes = only ?? SIZES

before(async () => {
  t = await launch({
    prepare: w => chatIn(w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [...parserTalk, uses('b1', 'Bash', { command: LONG_COMMAND, description: LONG })], permission: { id: 'b1', command: LONG_COMMAND, choices: CHOICES } }),
  })
  page = t.page
  page.setDefaultTimeout(5000)
  const r = await t.d.call('POST', '/v1/agents?wait=true', { folder: join(t.w.root, 'projects', 'web'), prompt: LONG, inWorktree: false, trustFolder: true })
  assert.equal(r.body.isOk, true, r.body.message)
  assert.equal((await t.d.call('POST', '/v1/todos', { title: LONG, folder: join(t.w.root, 'projects', 'web') })).status, 201)
  await until('the long-named agent', async () => (await t.d.get('/v1/agents')).body.agents.some(a => a.prompt.startsWith('Investigate')))
  changedRepo(join(t.w.root, 'projects', 'api'))
  await t.d.call('POST', '/v1/tickets/refresh')
  await until('the sprint board', async () => (await t.d.get('/v1/tickets')).body.tickets?.length > 0, 30000)
})

after(async () => {
  await t?.close()
})

for (const [width, height] of sizes) {
  test(`every screen fits a ${width}×${height} window, sidebar open and folded`, async () => {
    const from = problems.length
    await resize(width, height)
    for (const [name, go, { hover } = {}] of STATES) {
      try {
        await go()
      } catch (e) {
        problems.push(`${width}×${height}, ${name}: couldn't get there: ${reason(e)}`)
        await t.escape()
        // ast-grep-ignore: await-in-loop
        await t.allPages()
        continue
      }
      for (const open of [true, false]) {
        if (!(await page.locator('.scrim').count())) await setSidebar(open)
        if (hover) await go()
        await check(`${width}×${height}, sidebar ${(await sidebar()) > 64 ? 'open' : 'folded'}, ${name}`)
      }
    }
    await t.escape()
    const found = [...new Set(problems.slice(from))]
    assert.equal(found.length, 0, `${found.length} layout problems:\n${found.join('\n')}`)
  })
}
