import assert from 'node:assert/strict'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { REPO } from '../../tests/harness.mjs'
import { chatIn, reply } from '../../tests/e2e/chat-world.mjs'
import { PNG, launch, until } from './harness.mjs'

let page
let nav
let shot
let t

const FAKE_MIC = ['--use-fake-device-for-media-stream']
const prepare = w => {
  chatIn(w, { id: 's-done', job: 'job-done', folder: 'api', entries: [reply('Done.')] })
  w.env.DOMINUS_HOME = join(w.root, 'dominus-home')
  w.env.DOMINUS_SPEECH_ENGINE = join(REPO, 'tests/fixtures/speech-engine.mjs')
  const dir = join(w.env.DOMINUS_HOME, 'speech', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8')
  mkdirSync(dir, { recursive: true })
  for (const f of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) writeFileSync(join(dir, f), '')
}
const set = on => page.evaluate(v => window.dominus.call('PATCH', '/v1/settings', { 'dictation.on': v }), on)
const openChat = async () => {
  await page.evaluate(() => window.dominus.call('PATCH', '/v1/settings', { 'general.agentView': 'chat' }))
  await nav('board')
  await page.locator('main [data-agent=s-done]').first().click()
  return page.getByTestId('chat')
}
const mic = inside => inside.locator('.prompt-mic')
const isOpen = () => page.evaluate(() => window.micTracks.some(x => x.readyState === 'live'))
const openNewAgent = async () => {
  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New agent' })
  await dialog.waitFor()
  const task = dialog.getByRole('textbox', { name: 'Task' })
  await task.fill('')
  return { dialog, task }
}

before(async () => {
  t = await launch({ args: FAKE_MIC, prepare })
  ;({ page, nav, shot } = t)
  await page.evaluate(() => {
    window.micTracks = []
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async c => {
      const s = await real(c)
      window.micTracks.push(...s.getTracks())
      return s
    }
  })
})
after(async () => {
  await t?.close()
})
beforeEach(async () => {
  await t.escape()
})

test('off, no mic shows and the shortcut does nothing', async () => {
  await nav('board')
  const { dialog, task } = await openNewAgent()
  await task.fill('Fix it.')
  await page.keyboard.press('Control+Shift+Space')
  assert.equal(await mic(dialog).count(), 0)
  assert.equal(await dialog.locator('[data-dictation=off]').count(), 1)
  assert.equal(await page.evaluate(() => window.micTracks.length), 0)
  const refused = await page.evaluate(() => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'given', e => e.name))
  assert.equal(refused, 'NotAllowedError')
})

test('the shortcut dictates at the cursor, words appear while recording, and nothing is sent', async () => {
  await set(true)
  const { dialog, task } = await openNewAgent()
  await task.fill('Fix it. Thanks')
  await mic(dialog).waitFor()
  await t.painted()
  await task.evaluate(el => el.setSelectionRange(7, 7))
  await page.keyboard.press('Control+Shift+Space')
  await dialog.locator('[data-dictation=listening]').waitFor()
  await dialog.getByRole('status', { name: 'Recording' }).waitFor()
  await until('words while recording', async () => /^Fix it\. open a work tree.* Thanks$/.test(await task.inputValue()))
  await shot('dictation-recording')
  await page.keyboard.press('Control+Shift+Space')
  await dialog.locator('[data-dictation=off]').waitFor()
  assert.match(await task.inputValue(), /^Fix it\. open a work tree( and again)* Thanks$/)
  assert.equal(await isOpen(), false)
  assert.equal(await dialog.isVisible(), true)
})

test('Escape stops the dictation and leaves the dialog open, and typing meanwhile is kept', async () => {
  const { dialog, task } = await openNewAgent()
  await mic(dialog).click()
  await until('words', async () => (await task.inputValue()).startsWith('open a work tree'))
  await task.press('Home')
  await task.pressSequentially('Please ')
  await page.keyboard.press('Escape')
  await dialog.locator('[data-dictation=off]').waitFor()
  assert.equal(await dialog.isVisible(), true)
  assert.match(await task.inputValue(), /^Please open a work tree/)
})

test('changing the dictated words stops it and keeps the change', async () => {
  const { dialog, task } = await openNewAgent()
  await mic(dialog).click()
  await until('words', async () => (await task.inputValue()).startsWith('open a work tree'))
  await task.fill('My own words')
  await dialog.getByRole('alert').filter({ hasText: 'you changed its words' }).waitFor()
  assert.equal(await task.inputValue(), 'My own words')
  assert.equal(await isOpen(), false)
})

test('closing the dialog while recording lets go of the microphone', async () => {
  const { dialog } = await openNewAgent()
  await mic(dialog).click()
  await dialog.locator('[data-dictation=listening]').waitFor()
  assert.equal(await isOpen(), true)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await dialog.waitFor({ state: 'detached' })
  await until('the mic closed', async () => !(await isOpen()))
})

test('Start agent ends the dictation at once, and it stays off while the agent starts', async () => {
  const { dialog, task } = await openNewAgent()
  await mic(dialog).click()
  await until('words', async () => (await task.inputValue()).startsWith('open a work tree'))
  await dialog.getByRole('checkbox', { name: 'Jump to session' }).uncheck()
  const release = await t.holdReplies('/v1/agents?wait=true', 'POST')
  await dialog.getByRole('button', { name: /^(Start agent|Trust and start)$/ }).click()
  await dialog.getByRole('button', { name: 'Starting…' }).waitFor()
  await dialog.locator('[data-dictation=off]').waitFor()
  await until('the mic closed', async () => !(await isOpen()))
  const sent = await task.inputValue()
  await task.focus()
  await page.keyboard.press('Control+Shift+Space')
  await t.painted()
  assert.equal(await dialog.locator('[data-dictation=off]').count(), 1)
  assert.equal(await isOpen(), false)
  assert.equal(await task.inputValue(), sent)
  await release()
  await dialog.waitFor({ state: 'detached' })
})

test('no microphone, or a blocked one, says so and leaves the text alone', async () => {
  for (const [name, says] of [['NotFoundError', 'No microphone found.'], ['NotAllowedError', 'Microphone access is blocked.']]) {
    const { dialog, task } = await openNewAgent()
    await task.fill('Keep me')
    await page.evaluate(n => {
      const real = navigator.mediaDevices.getUserMedia
      navigator.mediaDevices.getUserMedia = async () => {
        navigator.mediaDevices.getUserMedia = real
        throw new DOMException('no', n)
      }
    }, name)
    await mic(dialog).click()
    await dialog.getByRole('alert').filter({ hasText: says }).waitFor()
    assert.equal(await task.inputValue(), 'Keep me')
    await t.escape()
  }
})

test('the other boxes have the same mic', async () => {
  await nav('tickets')
  await page.getByRole('button', { name: 'Create ticket' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Create ticket' })
  await mic(dialog).click()
  const box = dialog.getByRole('textbox', { name: 'Describe the ticket' })
  await until('words', async () => (await box.inputValue()).startsWith('open a work tree'))
  await mic(dialog).click()
  await dialog.locator('[data-dictation=off]').waitFor()
  await shot('dictation-create-ticket')
  await t.escape()
  await nav('logs')
  await page.getByRole('tab', { name: /^Watchers/ }).click()
  await mic(page.getByRole('form', { name: 'Add a watcher' })).first().waitFor()
  await nav('todo')
  await mic(page.locator('.todo-add')).waitFor()
  await page.getByRole('button', { name: 'Add by hand' }).click()
  const form = page.getByRole('dialog', { name: 'Add a todo' })
  await mic(form).click()
  await form.getByRole('status', { name: 'Recording' }).waitFor()
  const note = form.getByRole('textbox', { name: 'Note' })
  await until('words in the note', async () => (await note.inputValue()).startsWith('open a work tree'))
  await shot('dictation-todo-note')
  await t.escape()
  await nav('settings')
  await page.locator('[data-section=environments]').click()
  await page.getByRole('button', { name: 'Add an environment' }).click()
  await mic(page.getByTestId('environments')).click()
  const instructions = page.getByRole('textbox', { name: 'Instructions' })
  await until('words in the instructions', async () => (await instructions.inputValue()).startsWith('open a work tree'))
  await mic(page.getByTestId('environments')).click()
  await page.getByTestId('environments').locator('[data-dictation=off]').waitFor()
  await page.getByRole('button', { name: 'Discard' }).click()
})

test('Settings turns it on and shows the model', async () => {
  await nav('settings')
  await page.locator('[data-section=dictation]').click()
  await page.getByText('Installed', { exact: true }).waitFor()
  await shot('dictation-settings')
  const list = page.getByRole('table', { name: 'Words to replace' })
  assert.equal(await list.count(), 0)
  await page.getByRole('switch', { name: 'Replace misheard words' }).click()
  await list.waitFor()
  await page.getByRole('textbox', { name: 'When it hears' }).fill('cube control')
  await page.getByRole('textbox', { name: 'Write' }).fill('kubectl')
  await page.getByRole('button', { name: 'Add' }).click()
  await list.getByRole('row', { name: /cube control/ }).waitFor()
  await shot('dictation-words')
  await list.getByRole('button', { name: 'Remove cube control' }).click()
  await list.getByRole('row', { name: /cube control/ }).waitFor({ state: 'detached' })
})

test('an image waits for the words being dictated, rather than going out without them', async () => {
  await set(true)
  const chat = await openChat()
  const box = chat.getByRole('textbox', { name: /^Message/ })
  const send = chat.getByRole('button', { name: 'Send', exact: true })
  await chat.getByLabel('Images to attach').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await chat.getByRole('button', { name: /^Open Image/ }).waitFor()
  assert.equal(await send.isEnabled(), true)
  const release = await t.holdUploads()
  await chat.getByRole('button', { name: 'Dictate' }).click()
  await chat.locator('[data-dictation=listening]').waitFor()
  assert.equal(await send.isEnabled(), false)
  await box.press('Enter')
  await release()
  await until('dictated words', async () => (await box.inputValue()) !== '')
  assert.equal(await t.asked('POST /v1/agents/s-done/chat'), 0)
  assert.equal(await send.isEnabled(), true)
  await page.keyboard.press('Escape')
  await chat.locator('[data-dictation=off]').waitFor()
  await chat.getByRole('button', { name: /^Remove Image/ }).click()
  await box.fill('')
})

test('the chat has the mic beside Send while dictation is on, and sends only when you do', async () => {
  await set(true)
  const chat = await openChat()
  const box = chat.getByRole('textbox', { name: /^Message/ })
  await chat.getByRole('button', { name: 'Dictate' }).click()
  await chat.locator('[data-dictation=listening]').waitFor()
  const send = chat.getByRole('button', { name: 'Send', exact: true })
  await chat.getByRole('status', { name: 'Recording' }).waitFor()
  await until('the sound to move', async () => /v[1-9]/.test((await chat.locator('.prompt-wave path').getAttribute('d')) ?? ''))
  const seen = await page.evaluate(
    () =>
      new Promise(done => {
        const svg = document.querySelector('.prompt-wave svg')
        const frames = []
        const look = () => {
          const slide = svg.getAnimations()[0]?.effect.getKeyframes() ?? []
          frames.push({ bars: svg.firstElementChild.getAttribute('d'), x: svg.getBoundingClientRect().x, from: slide.map(k => k.transform)[0] ?? '' })
          if (frames.length === 60) done(frames)
          else requestAnimationFrame(look)
        }
        look()
      }),
  )
  assert.ok(seen.some((f, i) => i > 0 && f.bars === seen[i - 1].bars && f.x < seen[i - 1].x), 'the wave slides between two sounds')
  assert.ok(seen.some(f => Number.parseFloat(f.from.replace('translateX(', '')) > 8), 'a new sound takes over from where the last slide had got to')
  const wave = chat.locator('.prompt-wave svg')
  const barsNow = () => wave.locator('path').getAttribute('d')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const was = await barsNow()
  await until('new bars with less motion', async () => (await barsNow()) !== was)
  await until('no slide with less motion', () => wave.evaluate(el => el.getAnimations().length === 0))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const right = async at => (await at.boundingBox()).x
  assert.ok((await right(chat.locator('.prompt-wave'))) < (await right(mic(chat))) && (await right(mic(chat))) < (await right(send)))
  await shot('dictation-listening')
  await until('dictated words', async () => (await box.inputValue()) !== '')
  await shot('dictation-chat')
  await page.keyboard.press('Escape')
  await chat.locator('[data-dictation=off]').waitFor()
  assert.notEqual(await box.inputValue(), '')
  assert.equal(await chat.locator('.chat-you').count(), 0, 'nothing was sent')
  assert.equal(await isOpen(), false)
  await set(false)
  await mic(chat).waitFor({ state: 'detached' })
})

const announced = async change => {
  const revOf = snapshot => snapshot.revs['/v1/dictation']
  const was = revOf((await t.d.get('/v1/snapshot')).body)
  const live = t.d.events()
  try {
    change()
    await live.until(e => e.event === 'snapshot' && revOf(e.data) !== was)
  } finally {
    live.stop()
  }
}

test('with the speech model gone no mic shows, and it comes back once installed', async () => {
  await set(true)
  const chat = await openChat()
  await mic(chat).waitFor()
  const speech = join(t.w.env.DOMINUS_HOME, 'speech')
  await announced(() => renameSync(speech, `${speech}-away`))
  await mic(chat).waitFor({ state: 'detached' })
  await chat.getByRole('button', { name: 'Attach an image' }).waitFor()
  await announced(() => renameSync(`${speech}-away`, speech))
  await mic(chat).waitFor()
})
