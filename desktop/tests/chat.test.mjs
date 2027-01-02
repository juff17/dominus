import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { CHOICES, QUESTIONS, chatIn, got, linesOf, parserTalk, plans, reply, said, subagentIn, task, transcriptIn, uses } from '../../tests/e2e/chat-world.mjs'
import { stays } from '../../tests/stays.ts'
import { changedRepo } from './changed-repo.mjs'
import { PNG, holdsPlace, launch, showWindow, until } from './harness.mjs'

let t
const chat = () => t.page.getByTestId('chat')
const box = () => chat().getByRole('textbox', { name: /^Message/ })
const open = async id => {
  await t.nav('board')
  await t.page.locator(`main [data-agent=${id}]`).first().click()
  await chat().waitFor()
}

const talkOf = n => Array.from({ length: n }, (_, i) => [said(`Question ${i}`), reply(`Answer ${i}`)]).flat()
const firstPlace = async id => `before=${(await t.d.get(`/v1/agents/${id}/chat`)).body.items[0].n}`
const placeOf = async at => Math.round((await at.boundingBox()).y)
const starts = (id, description) => [uses(id, 'Agent', { description, prompt: description }), got(id, 'Launched')]
const withHelpers = [...plans('Find where the line is lost', 'Fix the loop', 'Add tests', 'Test Windows newlines', 'Check the import', 'Update the changelog', 'Open the PR'), ...task(1, 'completed'), ...task(2, 'completed'), ...task(3, 'completed'), ...task(4, 'in_progress'), ...starts('a1', 'Check the callers of parse()'), ...starts('a2', 'Find loops with the same bug'), ...['a3', 'a4', 'a5', 'a6'].flatMap(id => starts(id, `Read part ${id}`))]

before(async () => {
  t = await launch({
    prepare: w => {
      w.box.settings({ 'general.agentView': 'chat' })
      w.box.write(join(w.root, 'no-commands'), '')
      changedRepo(join(w.root, 'projects', 'api'))
      chatIn(w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: [...parserTalk, reply('Checking the callers.'), ...withHelpers, uses('p5', 'Read', { file_path: 'src/import.js' })] })
      subagentIn(w, { id: 's-work', folder: 'web', agent: 'agent-1', call: 'a1', name: 'Check the callers of parse()', entries: [said('Find every caller of parse()'), uses('g1', 'Grep', { pattern: 'parse(' })] })
      subagentIn(w, { id: 's-work', folder: 'web', agent: 'agent-2', call: 'a2', name: 'Find loops with the same bug', isFinished: true, entries: [said('Find the same bug elsewhere'), reply('Found 1 more, in src/import.js.')] })
      for (const id of ['a3', 'a4', 'a5', 'a6']) subagentIn(w, { id: 's-work', folder: 'web', agent: `agent-${id}`, call: id, name: `Read part ${id}`, isFinished: true, entries: [said('Read it'), reply('Nothing there.')] })
      subagentIn(w, { id: 's-perm', folder: 'api', agent: 'agent-7', call: 'a7', name: 'Read the test', isFinished: true, entries: [said('Read it'), reply('It waits a fixed time.')] })
      chatIn(w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Find the flaky test'), ...plans('Find it'), ...task(1, 'completed'), ...starts('a7', 'Read the test'), uses('b1', 'Bash', { command: 'npm test -- checkout' })], permission: { id: 'b1', command: 'npm test -- checkout', choices: CHOICES } })
      writeFileSync(transcriptIn(w, 's-past', 'api'), linesOf(talkOf(300)))
      chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', status: 'waiting', entries: [said('Fix it'), uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
    },
  })
  t.page.setDefaultTimeout(10_000)
})
after(async () => {
  await t?.close()
})

test('chat: the talk with its tool calls folded, the last ones open, and a patch on a click', async () => {
  await open('s-work')
  await chat().getByText('The loop in').waitFor()
  await chat().getByRole('button', { name: 'Edited 1 file, ran 1 command' }).click()
  await chat().getByRole('button', { name: /^Edit src\/parse\.js/ }).click()
  await chat().getByText('+ if (line) push(line)').waitFor()
  await chat().getByText('src/import.js', { exact: true }).waitFor()
})

test('chat: the strip over the box keeps the tasks and agents in sight, five tasks at most until you ask for all', async () => {
  await open('s-work')
  const strip = chat().getByRole('region', { name: 'Tasks and agents' })
  const head = strip.getByRole('button', { name: /^Tasks 3 of 7/ })
  assert.match(await head.innerText(), /Test Windows newlines[\s\S]*1 agent working/)
  assert.equal(await strip.getByRole('listitem').count(), 0)
  await head.click()
  assert.deepEqual(await strip.getByRole('listitem').allInnerTexts(), ['Add tests', 'Test Windows newlines', 'Check the import', 'Update the changelog', 'Open the PR'])
  await until('the end of the chat in sight', () => chat().getByRole('log').evaluate(el => el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 2))
  await strip.getByRole('button', { name: 'Show all 7 tasks' }).click()
  assert.equal(await strip.getByRole('listitem').count(), 7)
  const helpers = strip.getByRole('button', { name: /^(Check the callers|Find loops|Read part)/ })
  assert.match(await helpers.first().innerText(), /^Check the callers/)
  assert.equal(await helpers.count(), 5)
  await strip.getByRole('button', { name: 'Show all 6 agents' }).click()
  assert.equal(await helpers.count(), 6)
  await head.click()
})

test('chat: with every task done and no agent at work the strip is gone, and a permission still shows over an open subagent', async () => {
  await open('s-perm')
  const permission = chat().getByRole('region', { name: 'Permission' })
  await permission.waitFor()
  await chat().getByRole('button', { name: /^Read the test/ }).waitFor()
  assert.equal(await chat().getByRole('region', { name: 'Tasks and agents' }).count(), 0)
  await chat().getByRole('button', { name: /^Read the test/ }).click()
  await chat().getByRole('log', { name: 'Read the test' }).getByText('It waits a fixed time.').waitFor()
  await permission.getByText('npm test -- checkout').waitFor()
  await chat().getByRole('button', { name: 'Back to chat' }).click()
})

test('chat: a subagent opens in place of the chat, read only, and Back to chat returns', async () => {
  await open('s-work')
  await chat().getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  const taken = chat().getByRole('button', { name: /^Remove/ })
  await taken.waitFor()
  const log = chat().getByRole('log', { name: 'Chat' })
  await log.getByRole('button', { name: 'Edited 1 file, ran 1 command' }).click()
  await log.evaluate(el => el.scrollTo(0, 10))
  await t.settled()
  await log.getByRole('button', { name: /^Find loops with the same bug/ }).evaluate(el => el.click())
  await chat().getByRole('log', { name: 'Find loops with the same bug' }).getByText('Found 1 more').waitFor()
  assert.equal(await box().count(), 0)
  await chat().getByRole('button', { name: 'Back to chat' }).click()
  await chat().getByText('The loop in').waitFor()
  assert.equal(await log.evaluate(el => el.scrollTop), 10)
  assert.equal(await log.getByRole('button', { name: 'Edited 1 file, ran 1 command' }).getAttribute('aria-expanded'), 'true')
  await box().waitFor()
  await taken.click()
})

test('chat: what an open subagent writes shows soon after, long before the app would ask by itself', async () => {
  await open('s-work')
  await chat().getByRole('log', { name: 'Chat' }).getByRole('button', { name: /^Check the callers/ }).click()
  const log = chat().getByRole('log', { name: /^Check the callers/ })
  await log.getByText('Find every caller of parse()').waitFor()
  await t.settled()
  const file = join(transcriptIn(t.w, 's-work', 'web').replace(/\.jsonl$/, ''), 'subagents', 'agent-1.jsonl')
  const from = performance.now()
  for (let i = 0; i < 8; i++) {
    appendFileSync(file, linesOf([{ ...reply(`Place ${i} is safe.`), isSidechain: true }]))
    await log.getByText(`Place ${i} is safe.`).waitFor()
  }
  const ms = performance.now() - from
  await chat().getByRole('button', { name: 'Back to chat' }).click()
  assert.ok(ms < 4000, `8 lines, each written once the one before showed, took ${Math.round(ms)} ms. An app that only asks once a second takes 8000`)
})

test('chat: a subagent that ends while you watch shows its report, and the strip stops counting it', async () => {
  await open('s-work')
  const log = chat().getByRole('log')
  await log.getByRole('button', { name: /^Check the callers.*Grep parse/ }).waitFor()
  subagentIn(t.w, { id: 's-work', folder: 'web', agent: 'agent-1', call: 'a1', name: 'Check the callers of parse()', isFinished: true, entries: [said('Find every caller of parse()'), reply('All four callers are safe.')] })
  await log.getByRole('button', { name: /^Check the callers.*All four callers are safe/ }).waitFor()
  await chat().getByText('1 agent working').waitFor({ state: 'detached' })
  await chat().getByRole('button', { name: /^Tasks 3 of 7/ }).waitFor()
})

test('chat: a / list Claude Code couldn’t give is asked for again the next time / opens it', async () => {
  await open('s-work')
  const options = () => chat().getByRole('option')
  await t.settled()
  await box().fill('/')
  assert.equal(await options().count(), 0, 'no skill is installed here, so the short list is empty')
  rmSync(join(t.w.root, 'no-commands'))
  await box().fill('')
  await box().fill('/')
  await options().filter({ hasText: '/resume' }).first().waitFor()
  await box().fill('')
})

test('chat: each new line shows soon after it is written, long before the app would ask by itself', async () => {
  await open('s-work')
  await chat().getByText('Checking the callers.').waitFor()
  await t.settled()
  const from = performance.now()
  for (let i = 0; i < 8; i++) {
    appendFileSync(transcriptIn(t.w, 's-work', 'web'), linesOf([reply(`Caller ${i} is fine.`)]))
    await chat().getByText(`Caller ${i} is fine.`).waitFor()
  }
  const ms = performance.now() - from
  assert.ok(ms < 4000, `8 lines, each written once the one before showed, took ${Math.round(ms)} ms. An app that only asks once a second takes 8000`)
})

test('chat: older messages come in above what you read, also when a new line shows meanwhile', async () => {
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: talkOf(150) })
  await open('s-work')
  await chat().getByText('Answer 149', { exact: true }).waitFor()
  await t.settled()
  const release = await t.holdReplies(await firstPlace('s-work'))
  const first = chat().getByText('Question 111', { exact: true })
  await chat().getByRole('log', { name: 'Chat' }).evaluate(el => el.scrollTo(0, 60))
  const before = await placeOf(first)
  await release.isHeld()
  appendFileSync(transcriptIn(t.w, 's-work', 'web'), linesOf([reply('A new one below.')]))
  await chat().getByText('A new one below.').waitFor({ state: 'attached' })
  await release()
  await chat().getByText('Question 70', { exact: true }).waitFor({ state: 'attached' })
  assert.ok(Math.abs((await placeOf(first)) - before) <= 2, 'the message you were at is still there')
})

test('chat: scrolling up a long one with tool calls reaches its very first message, each message once', async () => {
  const out = 'a line of output like any other\n'.repeat(250)
  const entries = Array.from({ length: 400 }, (_, i) => [said(`Ask ${i}`), uses(`u${i}`, 'Bash', { command: `run ${i}` }), got(`u${i}`, out, { stdout: out }), reply(`Reply ${i}`)]).flat()
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries })
  await open('s-work')
  const flow = chat().getByRole('log', { name: 'Chat' })
  await flow.getByText('Reply 399', { exact: true }).waitFor()
  await until('the first message', async () => {
    await flow.evaluate(el => el.scrollTo(0, 0))
    return (await flow.getByText('Ask 0', { exact: true }).count()) === 1
  }, 30_000)
  assert.deepEqual(await flow.getByText(/^Ask \d+$/).allInnerTexts(), entries.filter(e => typeof e.message.content === 'string').map(e => e.message.content))
  assert.equal(await flow.getByRole('button', { name: /older/ }).count(), 0)
})

test('a past chat: older messages come in above the ones on screen, which are not drawn again', async () => {
  await t.nav('session')
  const past = t.page.locator('[data-past=s-past]')
  const head = t.page.locator('[data-group=past] .side-group-head')
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click()
  await past.click()
  const flow = t.page.getByRole('log', { name: 'Transcript, read-only' }).locator('.transcript-body')
  const line = n => flow.getByText(`Question ${n}`, { exact: true })
  await flow.getByText('Answer 299', { exact: true }).waitFor()
  await t.settled()
  await flow.evaluate(el => {
    globalThis.redrawn = 0
    new MutationObserver(list => (globalThis.redrawn += list.reduce((n, m) => n + [...m.removedNodes].filter(x => x.classList?.contains('turn')).length, 0))).observe(el, { childList: true })
  })
  await holdsPlace(flow, line(201), line(199))
  await flow.evaluate(el => el.scrollTo(0, 0))
  await line(0).waitFor()
  assert.equal(await t.page.evaluate(() => globalThis.redrawn), 0)
  assert.equal(await flow.getByText(/^Question \d+$/).count(), 300)
})

test('the ring turns while an agent works, also on a count, and holds still with reduced motion', async () => {
  const turning = at => at.locator('.glyph').first().evaluate(n => getComputedStyle(n).animationName)
  await open('s-work')
  assert.equal(await turning(chat().getByRole('status').filter({ hasText: 'Working' })), 'spin')
  await t.page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await turning(chat().getByRole('status').filter({ hasText: 'Working' })), 'none')
  await t.page.emulateMedia({ reducedMotion: 'no-preference' })
  await t.nav('board')
  assert.equal(await turning(t.page.getByRole('button', { name: /^\d+ working$/ })), 'spin')
})

test('the count in the folded sidebar turns and shimmers too', async () => {
  await t.page.getByRole('button', { name: 'Collapse sidebar' }).click()
  try {
    const count = t.page.getByRole('button', { name: 'Working: 1' })
    await count.waitFor()
    assert.deepEqual(await count.evaluate(el => ['.glyph.turns', '.light'].map(x => getComputedStyle(el.querySelector(x)).animationName)), ['spin', 'shimmer'])
  } finally {
    await t.page.getByRole('button', { name: 'Expand sidebar' }).click()
  }
})

test('a count of none working holds still, so an app at rest draws nothing', async () => {
  const at = { board: t.page.getByRole('button', { name: /^\d+ working$/ }), heading: t.page.locator('section[aria-label=Working] h2 .badge'), hub: t.page.locator('.hub-counts .badge').filter({ hasText: /^\d+ working$/ }), lane: t.page.locator('.hw-lanes section[aria-label=Working] h3 .badge') }
  const names = async where => at[where].evaluate(el => [el.querySelector('.glyph.turns'), el.querySelector('.light')].map(x => getComputedStyle(x).animationName))
  const file = join(t.w.box.claude, 'sessions', 's-work.json')
  const kept = readFileSync(file, 'utf8')
  await t.nav('hub')
  assert.deepEqual([await names('hub'), await names('lane')], [['spin', 'shimmer'], ['spin', 'shimmer']])
  const busy = (await t.d.get('/v1/snapshot')).body.agents.filter(a => a.state === 'working').map(a => a.id)
  assert.deepEqual(busy, ['s-work'])
  writeFileSync(file, JSON.stringify({ ...JSON.parse(kept), status: 'idle', statusUpdatedAt: Date.now() }))
  try {
    await at.hub.filter({ hasText: '0 working' }).waitFor()
    assert.deepEqual([await names('hub'), await names('lane')], [['none', 'none'], ['none', 'none']])
    await t.nav('board')
    assert.deepEqual([await names('board'), await names('heading')], [['none', 'none'], ['none', 'none']])
  } finally {
    writeFileSync(file, kept)
  }
  await t.page.getByRole('button', { name: '1 working' }).waitFor()
})

test('the ring and the shimmer only move layers, 60 times a second at most, and all together', async () => {
  await open('s-work')
  const status = chat().getByRole('status').filter({ hasText: 'Working' })
  const motion = part =>
    status.locator(part).evaluate(n => {
      const [a] = n.getAnimations()
      const { duration, easing } = a.effect.getTiming()
      const steps = /^steps\((\d+)\)$/.exec(getComputedStyle(n).animationTimingFunction)
      const changed = a.effect.getKeyframes().flatMap(k => Object.keys(k)).filter(k => !['offset', 'computedOffset', 'easing', 'composite'].includes(k))
      return { state: a.playState, from: a.startTime, easing, perSecond: Number(steps?.[1]) / (duration / 1000), changed: [...new Set(changed)] }
    })
  await Promise.all(
    ['.glyph.turns', '.light', '.light > span'].map(async part => {
      await until(`${part} to join the others`, async () => (await motion(part)).from === 0)
      assert.deepEqual(await motion(part), { state: 'running', from: 0, easing: 'linear', perSecond: 60, changed: ['transform'] })
    }),
  )
})

test('the ring and the shimmer go on behind an open dialog', async () => {
  const moving = () => t.page.evaluate(() => document.getAnimations().filter(a => ['spin', 'shimmer', 'shimmer-words', 'wheel-live'].includes(a.animationName) && !a.effect.target.closest('.dialog')).length)
  await open('s-work')
  await until('the motion to start', async () => (await moving()) > 2)
  await t.page.keyboard.press('Control+k')
  await t.page.locator('.scrim').first().waitFor()
  assert.ok((await moving()) > 2)
  await t.page.keyboard.press('Escape')
})

test('the words shimmer while an agent works, also in a heading and a count, and hold still with reduced motion', async () => {
  const light = at =>
    at.first().evaluate(n => {
      const l = n.querySelector('.light')
      const box = x => { const r = x.getBoundingClientRect(); return [r.width, r.height].map(Math.round) }
      return { isLit: getComputedStyle(l).display === 'block', words: [...l.querySelectorAll('[data-words]')].map(x => x.dataset.words).join('') === n.textContent, fits: getComputedStyle(l).display === 'none' || String([n.clientWidth, n.clientHeight]) === String(box(l)) }
    })
  const LIT = { isLit: true, words: true, fits: true }
  const DARK = { isLit: false, words: true, fits: true }
  const line = () => chat().getByRole('status').getByText('Working ·')
  const card = () => t.page.locator('section[aria-label=Working] [data-agent=s-work] .card-doing')
  const badge = () => t.page.locator('.session-name .badge .ellipsis')
  await open('s-work')
  assert.deepEqual(await light(line()), LIT)
  assert.deepEqual(await light(badge()), LIT)
  await t.page.emulateMedia({ reducedMotion: 'reduce' })
  assert.deepEqual(await light(line()), DARK)
  assert.deepEqual(await light(badge()), DARK)
  await t.page.emulateMedia({ reducedMotion: 'no-preference' })
  await t.nav('board')
  assert.deepEqual(await light(card()), LIT)
  assert.deepEqual(await light(t.page.locator('section[aria-label=Working] h2 .badge .ellipsis')), LIT)
  assert.deepEqual(await light(t.page.getByRole('button', { name: /^\d+ working$/ }).locator('.shimmer')), LIT)
})

test('chat: / filters the skills as you type, Tab picks one, and its hint shows until you write', async () => {
  await open('s-work')
  const options = () => chat().getByRole('option')
  await box().fill('/')
  await until('the whole list', async () => (await options().count()) > 8)
  await box().fill('/dmchk')
  await until('one match', async () => (await options().count()) === 1)
  assert.match(await options().first().textContent(), /\/dominus:check/)
  await box().press('Tab')
  assert.equal(await box().inputValue(), '/dominus:check ')
  await chat().getByText('[ticket | PR | branch]').waitFor()
  await box().fill('/rev')
  await until('review first', async () => /^\/review/.test(await options().first().textContent()))
  await box().press('ArrowDown')
  await box().press('Enter')
  assert.equal(await box().inputValue(), '/dominus:review ')
  await box().fill('/rev')
  await options().first().waitFor()
  await box().press('Escape')
  assert.equal(await options().count(), 0)
  await box().fill('')
})

test('chat: the text size setting changes messages, the message box and the skill’s hint together, at once', async () => {
  await open('s-work')
  await box().fill('/')
  await chat().getByRole('option').first().waitFor()
  await box().fill('/dominus:check ')
  const hint = chat().getByText('[ticket | PR | branch]')
  const fontOf = el => el.evaluate(x => `${getComputedStyle(x).fontSize}/${getComputedStyle(x).lineHeight}`)
  const sizes = async () => {
    const [agent, you, typed, hinted] = await Promise.all([chat().getByRole('article', { name: 'Agent' }), chat().locator('.chat-you'), box(), hint].map(el => fontOf(el.first())))
    return { agent, you, typed, hinted, row: await box().evaluate(x => x.clientHeight) }
  }
  const same = (font, row) => ({ agent: font, you: font, typed: font, hinted: font, row })
  const choose = value => t.d.call('PATCH', '/v1/settings', { 'general.chatTextSize': value })
  const shows = async want => {
    await until(`the text at ${want.agent}`, async () => (await sizes()).agent === want.agent)
    assert.deepEqual(await sizes(), want)
  }
  await shows({ ...same('13px/20px', 20), agent: '13px/21px' })
  await choose('medium')
  await shows(same('14px/22px', 22))
  await choose('large')
  await shows(same('15px/24px', 24))
  await choose('default')
  await shows({ ...same('13px/20px', 20), agent: '13px/21px' })
  await box().fill('')
})

test('chat: Send shows once there is text, and Stop takes its place while the agent works', async () => {
  const send = () => chat().getByRole('button', { name: 'Send', exact: true })
  const stop = () => chat().getByRole('button', { name: 'Stop this turn' })
  await open('s-work')
  await stop().waitFor()
  assert.equal(await send().count(), 0)
  await box().fill('And the tests')
  await send().waitFor()
  assert.equal(await stop().count(), 0)
  await box().fill('')
  await send().waitFor({ state: 'detached' })
  await open('s-perm')
  assert.deepEqual([await send().count(), await stop().count()], [0, 0])
})

test('chat: the mode under the message box switches the agent’s permission mode', async () => {
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [{ type: 'permission-mode', permissionMode: 'auto' }, reply('Ready.')], mode: 'auto' })
  await open('s-done')
  const mode = chat().getByRole('combobox', { name: 'Permission mode' })
  await mode.waitFor()
  assert.equal(await mode.inputValue(), 'auto')
  await mode.selectOption('acceptEdits')
  await until('the new mode', async () => (await t.d.get('/v1/agents/s-done/chat')).body.mode === 'acceptEdits')
  await until('the picker to show it', async () => (await mode.inputValue()) === 'acceptEdits' && mode.isEnabled())
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'waiting', entries: [said('Fix it'), uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
})

test('chat: the button under the message box switches the model and effort for the session', async () => {
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Ready.')], canSwitch: true })
  await open('s-done')
  const chip = chat().getByRole('button', { name: /^Model and effort/ })
  await chip.click()
  await chat().getByRole('button', { name: /^Sonnet/ }).click()
  await chat().getByRole('button', { name: 'Model and effort: Sonnet 5.6 · High' }).waitFor()
  await chip.click()
  await chat().getByRole('radio', { name: 'xhigh' }).waitFor()
  await chat().getByRole('radio', { name: 'Low' }).click()
  await chat().getByRole('button', { name: 'Model and effort: Sonnet 5.6 · Low' }).waitFor()
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'waiting', entries: [said('Fix it'), uses('ask', 'AskUserQuestion', { questions: QUESTIONS })], asked: 'ask', questions: QUESTIONS })
})

test('chat: a permission prompt is answered from its card', async () => {
  await open('s-perm')
  const card = chat().getByRole('region', { name: 'Permission' })
  await card.getByText('npm test -- checkout').waitFor()
  await card.getByRole('button', { name: 'Yes', exact: true }).click()
  await card.waitFor({ state: 'detached' })
  await chat().getByText('12 passed').waitFor()
})

test('chat: your own answer to a question keeps what was typed, and Enter goes on', async () => {
  await open('s-done')
  await chat().getByText('Something else').click()
  const answer = chat().getByRole('textbox', { name: 'Your answer' })
  await answer.fill('Use a real clock\nand wait')
  await answer.press('Enter')
  await chat().getByText('2 of 2').waitFor()
  await chat().getByRole('button', { name: 'Back' }).click()
  assert.equal(await answer.inputValue(), 'Use a real clock\nand wait')
})

test('chat: the focus ring of a question’s option goes around a round dot, not the whole row', async () => {
  await open('s-done')
  const radios = chat().getByRole('radio')
  await radios.first().waitFor()
  const boxes = await radios.evaluateAll(all => all.map(x => x.getBoundingClientRect()).map(b => [b.width, b.height]))
  assert.deepEqual(boxes.filter(([w, h]) => w !== h), [])
})

test('chat: questions one after the other, then the answers in the talk', async () => {
  await open('s-done')
  await chat().getByText('Fake the clock').click()
  await chat().getByRole('button', { name: 'Next' }).click()
  await chat().getByRole('checkbox', { name: /^Login/ }).check()
  await chat().getByRole('button', { name: 'Send answers' }).click()
  await until('the answers', async () => (await chat().getByRole('definition').allInnerTexts()).join() === 'Fake the clock,Login')
})

test('chat: an image goes out with no text, once, and comes back when it is refused', async () => {
  const POST = 'POST /v1/agents/s-done/chat'
  const thumb = () => chat().getByRole('button', { name: /^Open Image/ })
  const sendButton = () => chat().getByRole('button', { name: 'Send', exact: true })
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')], typed: 'half a tho' })
  await open('s-done')
  await chat().getByText('Done.', { exact: true }).waitFor()
  assert.equal(await sendButton().count(), 0)
  const was = await t.asked(POST)
  const release = await t.holdReplies('/v1/agents/s-done/chat', 'POST')
  await chat().getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await thumb().waitFor()
  await sendButton().click()
  await release.isHeld()
  await chat().getByText('1 image', { exact: true }).waitFor()
  await box().press('Enter')
  await t.painted()
  await release()
  await chat().getByText(/^Not sent\. There is unsent text/).waitFor()
  await thumb().waitFor()
  assert.equal(await t.asked(POST), was + 1)
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Ready.')] })
  await chat().getByText('Ready.', { exact: true }).waitFor()
  await box().press('Enter')
  await until('the image in the talk', async () => (await chat().locator('.chat-you:not(.waits)').allInnerTexts()).join() === '1 image')
  assert.equal(await thumb().count(), 0)
})

test('chat: Esc before the answer starts puts the message and its image back in the box, and it shows once when sent again', async () => {
  const thumb = () => chat().getByRole('button', { name: /^Open Image/ })
  const bubbles = () => chat().locator('.chat-you').allInnerTexts()
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Shall I?')], isSlow: true })
  await open('s-done')
  await chat().getByText('Shall I?', { exact: true }).waitFor()
  await chat().getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await thumb().waitFor()
  await box().fill('Yes, as shown')
  await box().press('Enter')
  await until('the message in the talk', async () => (await chat().locator('.chat-you:not(.waits)').count()) === 1)
  assert.equal(await box().inputValue(), '')
  await chat().getByRole('button', { name: 'Stop this turn' }).waitFor()
  await box().press('Escape')
  await until('the message in the box', async () => (await box().inputValue()) === 'Yes, as shown')
  await thumb().waitFor()
  await until('it to leave the talk', async () => (await bubbles()).length === 0)
  await box().press('Enter')
  await until('the message in the talk again', async () => (await chat().locator('.chat-you:not(.waits)').count()) === 1)
  assert.equal((await bubbles()).length, 1)
  assert.equal(await chat().getByText(/^Not sent/).count(), 0)
  assert.equal(await thumb().count(), 0)
})

test('chat: a message stopped after you left the chat and came back is in the box whole, its image as a path', async () => {
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('And now?')], isSlow: true })
  await open('s-done')
  await chat().getByText('And now?', { exact: true }).waitFor()
  await chat().getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await chat().getByRole('button', { name: /^Open Image/ }).waitFor()
  await box().fill('Yes, but keep the tests')
  await box().press('Enter')
  await until('the message in the talk', async () => (await chat().locator('.chat-you:not(.waits)').count()) === 1)
  await open('s-work')
  await open('s-done')
  await chat().getByRole('button', { name: 'Stop this turn' }).click()
  await until('the message in the box', async () => /^Yes, but keep the tests\n\[Image #1\] is \/.*\.png$/.test(await box().inputValue()))
  await box().fill('')
})

test('chat: a refusal that comes after you left the chat is still told', async () => {
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done again.')], typed: 'half a tho' })
  await open('s-done')
  await chat().getByText('Done again.', { exact: true }).waitFor()
  const release = await t.holdReplies('/v1/agents/s-done/chat', 'POST')
  await chat().getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await chat().getByRole('button', { name: /^Open Image/ }).waitFor()
  await box().press('Enter')
  await release.isHeld()
  await t.nav('board')
  await chat().waitFor({ state: 'detached' })
  await release()
  await t.toast().filter({ hasText: /^Your message to .+ wasn’t sent\. There is unsent text/ }).waitFor()
})

test('chat: an image with no text shows while it waits for the agent’s step to end', async () => {
  const content = 'The prompt has images attached: [Image #1] is /tmp/a.png. Read each one with the Read tool before you start.'
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', status: 'busy', entries: [reply('On it.'), { type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content }] })
  await open('s-done')
  await chat().getByText('Waits for this step to end').waitFor()
  assert.deepEqual(await chat().locator('.chat-you.waits').allInnerTexts(), ['1 image'])
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Ready.')] })
  await chat().getByText('Ready.', { exact: true }).waitFor()
})

test('chat: a message goes out on Enter, and a command with a menu points at the terminal', async () => {
  await open('s-done')
  await box().fill('Now the login test')
  await box().press('Enter')
  assert.equal(await box().inputValue(), '')
  await chat().getByText('Now the login test').waitFor()
  await box().fill('/model ')
  await box().press('Enter')
  await chat().getByText('/model opened a menu').waitFor()
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  assert.equal(await t.page.getByRole('tab', { name: 'Chat', exact: true }).getAttribute('aria-selected'), 'true')
  assert.equal(await t.page.getByRole('tab', { name: 'Terminal', exact: true }).count(), 0)
  await t.page.getByRole('button', { name: 'Back to chat' }).click()
  await box().waitFor()
  assert.equal(await t.page.getByTestId('terminal').count(), 0)
})

test('chat: a message Claude Code took as a paste shows once, with no tags', async () => {
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Paste it.')], isTagged: true })
  await open('s-done')
  await chat().getByText('Paste it.', { exact: true }).waitFor()
  const release = await t.holdReplies('/v1/agents/s-done/chat', 'POST')
  await box().fill('It fails:\nline one\nline two')
  await box().press('Enter')
  await release.isHeld()
  await until('the message in the talk', async () => (await chat().locator('.chat-you:not(.waits)').count()) === 1)
  assert.deepEqual(await chat().locator('.chat-you').allInnerTexts(), ['It fails:\nline one\nline two'])
  await release()
})

test('chat: a note from Changes is refused, not added to unsent text in the terminal you opened', async () => {
  chatIn(t.w, { id: 's-done', job: 'job-done', folder: 'api', entries: [said('Fix it')], typed: 'half a thought' })
  await open('s-done')
  await box().fill('Carry on')
  await box().press('Enter')
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  await t.page.getByRole('tab', { name: /^Changes/ }).click()
  await t.page.getByRole('radio', { name: 'Inline' }).click()
  await t.page.getByTestId('diff-body').locator('.cd-line.cd-add').first().hover()
  await t.page.getByRole('button', { name: /^Note to login-bug on line/ }).first().click()
  await t.page.getByRole('form', { name: /^Note to login-bug/ }).locator('textarea').fill('Why this line?')
  await t.page.getByRole('button', { name: 'Send to login-bug' }).click()
  await t.page.getByText(/^Couldn’t type into login-bug’s terminal: There is unsent text/).waitFor()
})

const justBeforeFiveSeconds = flow =>
  flow.locator('.chat-column > *').evaluateAll(all =>
    all.map(el => {
      el.style.animation = 'none'
      void el.offsetWidth
      el.style.animation = ''
      for (const one of el.getAnimations()) one.currentTime = 4990
      return getComputedStyle(el).visibility
    }),
  )

test('chat: opening one shows nothing until its messages are here, and says it is reading only after five seconds', async () => {
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: [reply('The newest line.')] })
  await t.nav('board')
  const release = await t.holdReplies('/v1/agents/s-work/chat')
  await open('s-work')
  await release.isHeld()
  const flow = chat().getByRole('log', { name: 'Chat' })
  assert.deepEqual(await justBeforeFiveSeconds(flow), ['hidden', 'hidden'], 'neither the reading line nor the Working line shows yet')
  await flow.getByText('Reading the chat…').waitFor()
  await flow.getByRole('status').filter({ hasText: 'Working' }).waitFor()
  await release()
  await flow.getByText('The newest line.').waitFor()
  assert.equal(await flow.getByText('Reading the chat…').count(), 0)
  assert.deepEqual(await justBeforeFiveSeconds(flow), ['visible', 'visible'], 'the Working line stays once the messages are here')
})

test('chat: one with no messages stays blank for five seconds from opening it, then says nothing was said yet', async () => {
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', entries: [] })
  await t.nav('board')
  await t.page.locator('section[aria-label=Working] [data-agent=s-perm]').waitFor({ state: 'detached' })
  const release = await t.holdReplies('/v1/agents/s-perm/chat')
  await open('s-perm')
  await release.isHeld()
  const flow = chat().getByRole('log', { name: 'Chat' })
  const line = await flow.getByText('Reading the chat…').elementHandle()
  await release()
  await flow.getByText('Nothing said yet.').waitFor({ state: 'attached' })
  assert.equal(await line.textContent(), 'Nothing said yet.', 'the wait goes on in the same line, not from the start in a new one')
  assert.deepEqual(await justBeforeFiveSeconds(flow), ['hidden'])
  await flow.getByText('Nothing said yet.').waitFor()
})

test('chat: a subagent with no messages yet stays blank for five seconds too', async () => {
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', entries: starts('a8', 'Read the docs') })
  subagentIn(t.w, { id: 's-perm', folder: 'api', agent: 'agent-8', call: 'a8', name: 'Read the docs', entries: [] })
  await open('s-perm')
  await chat().getByRole('log', { name: 'Chat' }).getByRole('button', { name: /^Read the docs/ }).click()
  const flow = chat().getByRole('log', { name: 'Read the docs' })
  await flow.getByText('Nothing said yet.').waitFor({ state: 'attached' })
  assert.equal((await justBeforeFiveSeconds(flow))[0], 'hidden')
  await flow.getByText('Nothing said yet.').waitFor()
  await chat().getByRole('button', { name: 'Back to chat' }).click()
})

test('chat: scrolling up reads the older messages by itself, and holds your place', async () => {
  const lines = Array.from({ length: 200 }, (_, i) => reply(`Line ${i} of the talk.`))
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', entries: lines })
  await open('s-work')
  const flow = chat().getByRole('log', { name: 'Chat' })
  const line = n => flow.getByText(`Line ${n} of the talk.`, { exact: true })
  await line(199).waitFor()
  await t.settled()
  assert.equal(await line(119).count(), 0, 'nothing older is read until you scroll')
  await holdsPlace(flow, line(121), line(119))
  await flow.evaluate(el => el.scrollTo(0, 0))
  await line(0).waitFor()
  assert.equal(await flow.getByRole('button', { name: /older/ }).count(), 0)
})

test('chat: back at the newest message the pages far above go, and scrolling up reads them again in place', async () => {
  const tool = [uses('far', 'Bash', { command: 'run far' }), got('far', 'far output', { stdout: 'far output' })]
  const entries = [...tool, ...Array.from({ length: 500 }, (_, i) => reply(`Mark ${i} of the talk.`))]
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', entries })
  await open('s-work')
  const flow = chat().getByRole('log', { name: 'Chat' })
  const mark = n => flow.getByText(`Mark ${n} of the talk.`, { exact: true })
  const fold = flow.getByRole('button', { name: 'Ran 1 command' })
  const toTop = () =>
    until('the first message', async () => {
      await flow.evaluate(el => el.scrollTo(0, 0))
      return (await fold.count()) === 1
    })
  const toEnd = () => flow.evaluate(el => el.scrollTo(0, el.scrollHeight))
  const keeps = (why, n) => stays(why, () => mark(n).count(), 1500)
  await mark(499).waitFor()
  await toTop()
  await fold.click()
  await toEnd()
  await keeps('an opened tool call keeps them', 0)
  await fold.evaluate(el => el.click())
  await box().focus()
  await mark(490).evaluate(el => getSelection().selectAllChildren(el))
  await flow.evaluate(el => el.scrollTo(0, el.scrollHeight - el.clientHeight - 30))
  await keeps('selected text keeps them', 0)
  await t.page.evaluate(() => getSelection().removeAllRanges())
  const seen = await placeOf(mark(499))
  await flow.evaluate(el => el.dispatchEvent(new Event('scroll')))
  await mark(0).waitFor({ state: 'detached' })
  assert.ok(Math.abs((await placeOf(mark(499))) - seen) <= 1, 'the newest message is still there')
  assert.deepEqual([await mark(419).count(), await mark(420).count()], [0, 1], 'as many stay as a chat opens with')
  await t.settled()
  await holdsPlace(flow, mark(421), mark(419))
  await keeps('nothing goes while you read further up', 419)
  await toTop()
  assert.deepEqual(await flow.getByText(/^Mark \d+ of/).allInnerTexts(), Array.from({ length: 500 }, (_, i) => `Mark ${i} of the talk.`))
})

test('chat: what the agent asks is read once when its chat opens, and not at all while it asks nothing', async () => {
  const reads = id => t.asked(`/v1/agents/${id}/chat/ask`)
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'waiting', entries: [said('Test it'), uses('b9', 'Bash', { command: 'npm test -- basket' })], permission: { id: 'b9', command: 'npm test -- basket', choices: CHOICES } })
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: [reply('Looking.')] })
  await open('s-work')
  await t.settled()
  const [quiet, asking] = [await reads('s-work'), await reads('s-perm')]
  const from = performance.now()
  await open('s-perm')
  await chat().getByRole('region', { name: 'Permission' }).getByText('npm test -- basket').waitFor()
  const again = await reads('s-perm') - asking - 1
  assert.ok(again >= 0 && again <= Math.floor((performance.now() - from) / 4000), `read ${again} times more than it should`)
  await open('s-work')
  for (const text of ['One step', 'Two steps']) {
    appendFileSync(transcriptIn(t.w, 's-work', 'web'), linesOf([uses(text, 'Bash', { command: text })]))
    await chat().getByRole('button', { name: new RegExp(text) }).waitFor()
  }
  await t.settled()
  assert.equal(await reads('s-work'), quiet)
})

test('chat: a hidden window reads nothing, and shows what was said as soon as it is back', async () => {
  chatIn(t.w, { id: 's-work', job: 'job-work', folder: 'web', status: 'busy', entries: [reply('Before.')] })
  await open('s-work')
  const log = chat().getByRole('log', { name: 'Chat' })
  await log.getByText('Before.').waitFor()
  await t.settled()
  await showWindow(t.page, false)
  const reads = await t.asked('/v1/agents/s-work/chat')
  appendFileSync(transcriptIn(t.w, 's-work', 'web'), linesOf([reply('While you were away.')]))
  await until('the backend to know it', async () => JSON.stringify((await t.d.get('/v1/agents/s-work/chat')).body).includes('While you were away.'))
  await stays('nothing is read or drawn', async () => (await t.asked('/v1/agents/s-work/chat')) === reads && !(await log.getByText('While you were away.').count()), 1500)
  await showWindow(t.page, true)
  await log.getByText('While you were away.').waitFor({ timeout: 1000 })
})

test('chat: a failed read of older messages is asked for once, then again on a click or a new connection', async () => {
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', entries: Array.from({ length: 400 }, (_, i) => reply(`Row ${i} of the talk.`)) })
  await open('s-perm')
  const flow = chat().getByRole('log', { name: 'Chat' })
  const row = n => flow.getByText(`Row ${n} of the talk.`, { exact: true })
  const again = flow.getByRole('button', { name: 'Couldn’t read older. Try again' })
  const polls = () => t.heard('/v1/agents/s-perm/chat')
  const failNext = () =>
    t.app.evaluate(({ ipcMain }) => {
      const handlers = ipcMain._invokeHandlers
      const real = handlers.get('api:call')
      globalThis.failedReads = 0
      handlers.set('api:call', async (e, method, path, ...rest) => {
        if (!path.includes('before=')) return real(e, method, path, ...rest)
        globalThis.failedReads++
        return { status: 500, type: 'application/json', body: {} }
      })
      globalThis.readAgain = () => handlers.set('api:call', real)
    })
  const works = () => t.app.evaluate(() => globalThis.readAgain())
  await row(399).waitFor()
  await t.settled()
  await failNext()
  await flow.evaluate(el => el.scrollTo(0, 0))
  await again.waitFor()
  for (const text of ['One more', 'Two more']) {
    const was = await polls()
    appendFileSync(transcriptIn(t.w, 's-perm', 'api'), linesOf([reply(text)]))
    await until('the chat to be read again', async () => (await polls()) > was)
  }
  assert.equal(await t.app.evaluate(() => globalThis.failedReads), 1)
  await works()
  await again.click()
  await row(300).waitFor()
  await again.waitFor({ state: 'detached' })
  await failNext()
  await flow.evaluate(el => el.scrollTo(0, 0))
  await again.waitFor()
  await works()
  const connection = isUp => t.app.evaluate(({ BrowserWindow }, up) => BrowserWindow.getAllWindows().forEach(w => w.webContents.send('api:event', { type: 'connection', data: { isUp: up } })), isUp)
  await connection(false)
  await t.page.getByTestId('connection').filter({ hasText: 'live' }).waitFor({ state: 'detached' })
  await connection(true)
  await row(200).waitFor()
})

test('chat: when the older messages come with a problem, the chat says so', async () => {
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', entries: Array.from({ length: 200 }, (_, i) => reply(`Part ${i} of the talk.`)) })
  await open('s-perm')
  const flow = chat().getByRole('log', { name: 'Chat' })
  await flow.getByText('Part 199 of the talk.', { exact: true }).waitFor()
  await t.settled()
  await t.app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const real = handlers.get('api:call')
    handlers.set('api:call', async (e, method, path, ...rest) => {
      const r = await real(e, method, path, ...rest)
      if (!path.includes('before=')) return r
      handlers.set('api:call', real)
      return { ...r, body: { ...r.body, problem: 'The disk is gone' } }
    })
  })
  await flow.evaluate(el => el.scrollTo(0, 0))
  await flow.getByText('Couldn’t read the chat: The disk is gone').waitFor()
})

test('chat: older messages that arrive while another tab is open wait until you are back, in the same place', async () => {
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', entries: Array.from({ length: 240 }, (_, i) => reply(`Step ${i} of the talk.`)) })
  await open('s-perm')
  const flow = chat().getByRole('log', { name: 'Chat' })
  const step = n => flow.getByText(`Step ${n} of the talk.`, { exact: true })
  await step(239).waitFor()
  await t.settled()
  const release = await t.holdReplies(await firstPlace('s-perm'))
  await flow.evaluate(el => el.scrollTo(0, 60))
  await release.isHeld()
  await t.page.getByRole('tab', { name: /^Changes/ }).click()
  await release()
  await t.settled()
  await t.page.getByRole('tab', { name: 'Chat', exact: true }).click()
  await step(159).waitFor()
  await t.settled()
  assert.equal(await step(79).count(), 0, 'one page was read, not two')
  const { top, bottom } = await flow.evaluate(el => {
    const box = el.getBoundingClientRect()
    return { top: box.top, bottom: box.bottom }
  })
  const { y } = await step(162).boundingBox()
  assert.ok(y > top && y < bottom, 'what you were reading is still on screen')
})

test('chat: Open terminal in a pop-out brings the terminal there from the main window', async () => {
  await open('s-perm')
  await box().fill('/model ')
  await box().press('Enter')
  await chat().getByRole('button', { name: 'Open terminal' }).click()
  await t.page.getByTestId('terminal').waitFor()
  await t.page.evaluate(() => window.dominus.win.popOut({ kind: 'agent', id: 's-perm', tab: 'chat' }))
  const pop = await until('the pop-out', () => t.app.windows().find(p => p.url().endsWith('#pop/agent/s-perm/chat')))
  await pop.getByRole('textbox', { name: /^Message/ }).fill('/model ')
  await pop.getByRole('textbox', { name: /^Message/ }).press('Enter')
  await pop.getByRole('button', { name: 'Open terminal' }).click()
  await pop.getByTestId('terminal').waitFor()
  await t.page.getByTestId('elsewhere').getByText('This terminal is open in its own window.').waitFor()
})

test('chat: a new agent’s first message, which names it until it has a name, is not in the message box', async () => {
  const session = join(t.w.box.claude, 'sessions', 's-perm.json')
  const { name: _name, nameSource: _source, ...unnamed } = JSON.parse(readFileSync(session, 'utf8'))
  writeFileSync(session, JSON.stringify(unnamed))
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'busy', entries: [said('Speed up the slow import')] })
  await open('s-perm')
  await chat().getByRole('textbox', { name: 'Message Speed up the slow import' }).waitFor()
  await chat().getByRole('log', { name: 'Chat' }).getByText('Speed up the slow import').waitFor()
  assert.deepEqual([await box().inputValue(), await box().getAttribute('placeholder')], ['', 'Message the agent, or type / for skills'])
})

test('chat: an agent whose turn is over is free to chat with while its subagent works', async () => {
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'busy', entries: [said('Check the callers'), ...starts('a9', 'Check the callers'), reply('A subagent checks them.')] })
  subagentIn(t.w, { id: 's-perm', folder: 'api', agent: 'agent-9', call: 'a9', name: 'Check the callers', entries: [said('Find every caller'), uses('g9', 'Grep', { pattern: 'parse(' })] })
  await open('s-perm')
  const working = chat().getByRole('status').getByText('Working ·')
  const stop = chat().getByRole('button', { name: 'Stop this turn' })
  const badge = t.page.locator('.session-name .badge .ellipsis')
  await working.waitFor()
  await stop.waitFor()
  const line = entry => appendFileSync(transcriptIn(t.w, 's-perm', 'api'), linesOf([{ ...entry, timestamp: new Date().toISOString() }]))
  line({ type: 'system', subtype: 'turn_duration', durationMs: 1000, pendingBackgroundAgentCount: 1 })
  await working.waitFor({ state: 'detached' })
  await stop.waitFor({ state: 'detached' })
  await chat().getByRole('region', { name: 'Tasks and agents' }).getByText('1 agent working').waitFor()
  assert.equal(await box().getAttribute('placeholder'), 'The agent is free to chat while its subagents work')
  assert.equal(await badge.textContent(), 'Subagents working')
  line(said('And the tests?'))
  await working.waitFor()
  await stop.waitFor()
  assert.equal(await badge.textContent(), 'Working')
})

test('chat: subagents that wait for their own background work stay in the strip, and count as working again once they carry on', async () => {
  const names = ['Set A', 'Set B', 'Set C', 'Set D']
  const sub = (name, isFinished, ...more) => subagentIn(t.w, { id: 's-perm', folder: 'api', agent: `agent-${name.at(-1)}`, call: `call-${name.at(-1)}`, name, isFinished, entries: [said(`Test ${name}`), uses('run', 'Bash', { command: `./test.sh ${name.at(-1)}` }), got('run', 'Running in the background'), ...more] })
  const notice = (name, how) => said(`<task-notification>\n<task-id>${name.at(-1)}</task-id>\n<tool-use-id>call-${name.at(-1)}</tool-use-id>\n<status>completed</status>\n<summary>Agent "${name}" ${how}</summary>\n</task-notification>`)
  const pauses = name => notice(name, 'is waiting on its own background work')
  const line = entry => appendFileSync(transcriptIn(t.w, 's-perm', 'api'), linesOf([entry]))
  for (const name of names) sub(name, name < 'Set C')
  chatIn(t.w, { id: 's-perm', job: 'job-perm', folder: 'api', status: 'busy', entries: [said('Test all four sets'), ...names.flatMap(name => starts(`call-${name.at(-1)}`, name)), pauses('Set A'), pauses('Set B'), reply('They run.')] })
  await open('s-perm')
  const strip = chat().getByRole('region', { name: 'Tasks and agents' })
  const head = strip.getByRole('button', { name: /agents? (working|waiting)/ })
  await strip.getByText('2 agents working, 2 waiting', { exact: true }).waitFor()
  await head.click()
  const rows = strip.getByRole('button', { name: /^Set/ })
  assert.deepEqual((await rows.allInnerTexts()).map(x => x.split('\n')[0]), ['Set C', 'Set D', 'Set A', 'Set B'])
  assert.deepEqual(await rows.evaluateAll(all => all.map(x => [!!x.querySelector('.turns'), !!x.querySelector('.shimmer')])), [[true, true], [true, true], [false, false], [false, false]], 'only the ones at work move')
  await rows.nth(2).click()
  await chat().locator('.chat-subhead').getByText('Waiting', { exact: true }).waitFor()
  assert.equal(await chat().getByRole('status').getByText('Working ·').count(), 0)
  sub('Set A', false, said('The tests ended'), uses('diff', 'Bash', { command: 'git diff' }))
  await chat().locator('.chat-subhead').getByText('Working', { exact: true }).waitFor()
  await chat().getByRole('button', { name: 'Back to chat' }).click()
  await strip.getByText('3 agents working, 1 waiting', { exact: true }).waitFor()
  for (const name of ['Set A', 'Set C', 'Set D']) {
    sub(name, true, reply('It runs in the background.'))
    line(pauses(name))
  }
  line({ type: 'system', subtype: 'turn_duration', timestamp: new Date().toISOString(), durationMs: 1000 })
  await strip.getByText('4 agents waiting', { exact: true }).waitFor()
  await until('the agent to be free', async () => (await box().getAttribute('placeholder')) === 'The agent is free to chat while its subagents work')
  assert.equal(await head.evaluate(el => !!el.querySelector('.turns')), false)
  for (const name of names) line(notice(name, 'finished'))
  await strip.waitFor({ state: 'detached' })
})

test('chat: the setting puts the terminal in the same tab', async () => {
  await t.d.call('PATCH', '/v1/settings', { 'general.agentView': 'terminal' })
  await t.nav('board')
  await t.page.locator('main [data-agent=s-work]').first().click()
  await t.page.getByTestId('terminal').waitFor()
  assert.equal(await t.page.getByRole('tab', { name: 'Chat', exact: true }).getAttribute('aria-selected'), 'true')
  assert.equal(await t.page.getByRole('tab', { name: 'Terminal', exact: true }).count(), 0)
})
