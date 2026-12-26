import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { TERMINAL_TEXT } from '../../../backend/settings/terminal-size.ts'
import { Zoom, termSize, zoomOf } from './termsize.ts'

const key = (k: string, o: Partial<Parameters<typeof zoomOf>[0]> = {}) => ({ key: k, ctrlKey: true, altKey: false, metaKey: false, ...o })
const settled = () => new Promise(r => setImmediate(r))

function sized(answer: () => Promise<string> = async () => '') {
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout'] })
  const sent: number[] = []
  const said: string[] = []
  const shown: number[] = []
  const s = termSize(n => (sent.push(n), answer()), why => said.push(why))
  s.follow(n => shown.push(n))
  const pass = async () => {
    mock.timers.tick(300)
    await settled()
  }
  return { ...s, sent, said, shown, pass }
}

test('Ctrl with plus, equals, minus or 0 zooms, and Ctrl+_ still reaches the program', () => {
  assert.deepEqual(['+', '=', '-', '0', '_', 'c'].map(k => zoomOf(key(k))), [Zoom.In, Zoom.In, Zoom.Out, Zoom.Reset, null, null])
  assert.equal(zoomOf(key('=', { ctrlKey: false })), null)
  assert.equal(zoomOf(key('=', { altKey: true })), null)
  assert.equal(zoomOf(key('=', { metaKey: true })), null)
})

test('several presses show at once and save once, and 0 goes back to the default', async () => {
  const s = sized()
  s.zoom(Zoom.In)
  s.zoom(Zoom.In)
  s.zoom(Zoom.In)
  assert.deepEqual(s.shown, [14, 15, 16])
  await s.pass()
  assert.deepEqual(s.sent, [16])
  s.zoom(Zoom.Reset)
  await s.pass()
  assert.deepEqual([s.now(), s.sent], [TERMINAL_TEXT.start, [16, TERMINAL_TEXT.start]])
})

test('the size stops at its smallest and largest', async () => {
  const s = sized()
  s.heard(TERMINAL_TEXT.max)
  s.zoom(Zoom.In)
  await s.pass()
  assert.deepEqual([s.now(), s.sent], [TERMINAL_TEXT.max, []])
  s.heard(TERMINAL_TEXT.min)
  s.zoom(Zoom.Out)
  await s.pass()
  assert.deepEqual([s.now(), s.sent], [TERMINAL_TEXT.min, []])
})

test('a change in Settings shows, but an older one never undoes a press still being saved', async () => {
  const s = sized()
  s.heard(20)
  assert.equal(s.now(), 20)
  s.zoom(Zoom.In)
  s.heard(18)
  assert.equal(s.now(), 21)
  await s.pass()
  s.heard(21)
  s.heard(12)
  assert.equal(s.now(), 12)
})

test('a size that can’t be saved goes back to the saved one and says why', async () => {
  const s = sized(async () => 'dominusd isn’t answering')
  s.heard(15)
  s.zoom(Zoom.In)
  await s.pass()
  assert.deepEqual([s.now(), s.said], [15, ['dominusd isn’t answering']])
})

test('a press while the last one is being saved is kept and saved too', async () => {
  const waiting: ((why: string) => void)[] = []
  const s = sized(() => new Promise(r => waiting.push(r)))
  s.zoom(Zoom.In)
  await s.pass()
  s.zoom(Zoom.In)
  waiting[0]?.('')
  await settled()
  s.heard(14)
  assert.equal(s.now(), 15)
  await s.pass()
  waiting[1]?.('')
  await settled()
  assert.deepEqual([s.now(), s.sent], [15, [14, 15]])
})
