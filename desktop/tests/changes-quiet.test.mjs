import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chatIn, got, linesOf, reply, said, transcriptIn, uses } from '../../tests/e2e/chat-world.mjs'
import { launch, until } from './harness.mjs'

const FILES = ['one.ts', 'two.ts', 'three.ts']
const LINES = 60
const CHANGED = [5, 30, 50]

let t
let page
let api
let calls = 0

const textOf = (name, changed) => Array.from({ length: LINES }, (_, i) => `export const ${name.replace('.ts', '')}${i} = ${changed.includes(i) ? '"new"' : '"old"'}\n`).join('')
const agentIs = (w, status, entries = [said('Fix it')]) => chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', status, entries })
const write = (name, changed) => writeFileSync(join(api, name), textOf(name, changed))

before(async () => {
  t = await launch({
    prepare: w => {
      w.box.settings({ 'general.agentView': 'chat' })
      api = join(w.root, 'projects', 'api')
      const git = (...a) => {
        const r = spawnSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
        assert.equal(r.status, 0, r.stderr)
      }
      for (const f of FILES) write(f, [])
      git('add', '.')
      git('commit', '-qm', 'Start')
      for (const f of FILES) write(f, CHANGED)
      agentIs(w, 'busy')
    },
  })
  ;({ page } = t)
  page.setDefaultTimeout(10_000)
  await t.nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await tab(/^Changes/)
  await Promise.all(FILES.map(f => file(f).locator('.hljs-keyword').first().waitFor()))
  await changes().evaluate(el => {
    const drawn = []
    const note = list => {
      for (const { target } of list) {
        const at = target.nodeType === 1 ? target : target.parentElement
        if (at && !at.closest('.cd-note')) drawn.push(at.closest('[data-diff-file]')?.dataset.diffFile ?? at.closest('[data-file]')?.dataset.file ?? 'around')
      }
    }
    const seen = new MutationObserver(note)
    seen.observe(el, { subtree: true, childList: true, characterData: true, attributes: true })
    window.drawnParts = () => {
      note(seen.takeRecords())
      return [...new Set(drawn.splice(0))].sort()
    }
  })
})

after(async () => {
  await t?.close()
})

const changes = () => page.getByTestId('changes')
const file = name => page.getByTestId('diff-body').locator(`[data-diff-file="${name}"]`)
const tab = name => page.getByRole('tab', { name }).click()
const drawn = async () => {
  await t.settled()
  return page.evaluate(() => window.drawnParts())
}
const addedIn = name => file(name).locator('.line-count .add').innerText()

const noteBox = () => page.getByRole('textbox', { name: /^Note to/ })
async function openNote() {
  const line = file('one.ts').locator('[data-row]').filter({ has: page.locator('.cd-add') }).first()
  await line.hover()
  await line.locator('.cd-plus').click()
}

async function toolCall() {
  calls++
  appendFileSync(transcriptIn(t.w, 's-done', 'api'), linesOf([...(calls > 1 ? [got(`call-${calls - 1}`, 'ok')] : []), reply(`Step ${calls}.`), uses(`call-${calls}`, 'Bash', { command: `npm test -- part-${calls}` })]))
  await page.getByTestId('chat').locator('.chat-doing').filter({ hasText: `part-${calls}` }).waitFor({ state: 'attached' })
  await t.settled()
}

test('a tool call draws no file again, and an edit draws the edited one alone', async () => {
  await drawn()
  const was = await t.heard('/agents/s-done/changes')
  await toolCall()
  await until('the changes read again', async () => (await t.heard('/agents/s-done/changes')) > was)
  assert.deepEqual((await drawn()).filter(x => x !== 'around'), [])
  write('two.ts', [...CHANGED, 9])
  await toolCall()
  await until('the new count', async () => (await addedIn('two.ts')) === '+4')
  await until('the new line', async () => (await file('two.ts').locator('.cd-add').count()) === 4)
  assert.deepEqual((await drawn()).filter(x => x !== 'around'), ['two.ts'])
})

test('a tick draws only the file it marks, and a note only the file it is on', async () => {
  await drawn()
  await file('three.ts').getByRole('checkbox', { name: 'Viewed' }).check()
  await until('the tick folds it', async () => (await file('three.ts').locator('[data-row]').count()) === 0)
  assert.deepEqual((await drawn()).filter(x => x !== 'around'), ['three.ts'])
  await openNote()
  await drawn()
  await noteBox().pressSequentially('Half')
  assert.deepEqual((await drawn()).filter(x => x !== 'around'), ['one.ts'], 'the count sees a file drawn again with nothing new in it')
  await noteBox().press('Escape')
  await file('three.ts').getByRole('checkbox', { name: 'Viewed' }).uncheck()
})

test('behind Chat nothing of Changes is drawn, and it comes back as you left it, with what changed since', async () => {
  const body = page.getByTestId('diff-body')
  await openNote()
  await noteBox().fill('Half')
  await file('three.ts').locator('.ap-fold').click()
  await body.evaluate(el => el.scrollTo(0, 70))
  await t.settled()
  await tab(/^Chat/)
  await changes().waitFor({ state: 'hidden' })
  await drawn()
  write('two.ts', [...CHANGED, 9, 12])
  await toolCall()
  const was = await t.heard('/agents/s-done/changes')
  agentIs(t.w, 'idle', [said('Fix it'), reply('Fixed.')])
  await until('the changes read behind Chat', async () => (await t.heard('/agents/s-done/changes')) > was)
  assert.deepEqual(await drawn(), [])
  const first = await page.evaluate(async () => {
    const el = [...document.querySelectorAll('[role=tab]')].find(x => x.textContent.startsWith('Changes'))
    el.click()
    await new Promise(done => requestAnimationFrame(() => setTimeout(done)))
    const list = document.querySelector('[data-testid=diff-body]')
    const at = name => list.querySelector(`[data-diff-file="${name}"]`)
    return {
      top: list.scrollTop,
      note: list.querySelector('.cd-note textarea')?.value,
      rows: ['one.ts', 'two.ts', 'three.ts'].map(f => at(f).querySelectorAll('[data-row]').length > 0),
    }
  })
  assert.deepEqual(first, { top: 70, note: 'Half', rows: [true, true, false] })
  await until('the edit made meanwhile', async () => (await addedIn('two.ts')) === '+5' && (await file('two.ts').locator('.cd-add').count()) === 5)
  assert.equal(await body.evaluate(el => el.scrollTop), 70)
})

test('a diff that could not be read is read again by itself, and alone', async () => {
  agentIs(t.w, 'busy')
  await drawn()
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    globalThis.failedDiffs = 0
    globalThis.readDiffs = () => handlers.set('api:call', real)
    handlers.set('api:call', async (e, method, path, ...rest) => {
      if (!path.includes('/changes/diff')) return real(e, method, path, ...rest)
      globalThis.failedDiffs++
      return { status: 500, type: 'application/problem+json', body: { title: 'The disk is gone' } }
    })
  })
  write('two.ts', [...CHANGED, 9, 12, 20])
  await toolCall()
  await until('the new count', async () => (await addedIn('two.ts')) === '+6')
  await until('the read to fail', () => t.app.evaluate(() => globalThis.failedDiffs > 0))
  assert.equal(await file('two.ts').locator('.cd-add').count(), 5, 'the lines read before stay')
  await t.app.evaluate(() => globalThis.readDiffs())
  await until('the new line', async () => (await file('two.ts').locator('.cd-add').count()) === 6)
  assert.deepEqual((await drawn()).filter(x => x !== 'around' && x !== 'one.ts'), ['two.ts'])
})

test('a file the agent changed since it was shown keeps no tick, and says why', async () => {
  const box = file('two.ts').getByRole('checkbox', { name: 'Viewed' })
  write('two.ts', [...CHANGED, 9, 12, 20, 40])
  await box.click()
  await page.locator('.toast').filter({ hasText: 'two.ts changed after it was shown here' }).waitFor()
  await until('the new count', async () => (await addedIn('two.ts')) === '+7')
  await until('the new line', async () => (await file('two.ts').locator('.cd-add').count()) === 7)
  await until('no tick', async () => !(await box.isChecked()))
  await box.check()
  await until('the tick folds it', async () => (await file('two.ts').locator('[data-row]').count()) === 0)
  await page.getByText('All viewed').waitFor()
})

test('one commit’s files have no Viewed tick, and their headers keep their height', async () => {
  const ticks = () => changes().locator('.check').filter({ hasText: /viewed/i }).count()
  const heightOf = async name => (await file(name).locator('.cd-head').boundingBox()).height
  const tall = await heightOf('one.ts')
  assert.equal(await ticks(), FILES.length + 1)
  await changes().getByRole('button', { name: /^Compare/ }).click()
  await page.getByRole('menuitemradio', { name: /Start/ }).click()
  await until('the files of the commit', async () => (await addedIn('two.ts').catch(() => '')) === `+${LINES}`)
  assert.equal(await ticks(), 0)
  assert.equal(await file('two.ts').locator('.ap-fold').getAttribute('aria-expanded'), 'true')
  assert.equal(await heightOf('one.ts'), tall)
  await changes().getByRole('button', { name: /^Compare/ }).click()
  await page.getByRole('menuitemradio', { name: /Uncommitted changes/ }).click()
  await until('the tick is back', async () => await file('two.ts').getByRole('checkbox', { name: 'Viewed' }).isChecked().catch(() => false))
})
