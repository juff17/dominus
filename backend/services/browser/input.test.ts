import assert from 'node:assert/strict'
import { test } from 'node:test'

import { webAddress } from './address.ts'
import { type Input, keyEvent, readInput } from './input.ts'

test('a typed address is a web address or nothing', () => {
  const cases: [string, string | null][] = [
    ['example.com/a', 'https://example.com/a'],
    ['localhost:3000', 'http://localhost:3000'],
    ['127.0.0.1:8080/x', 'http://127.0.0.1:8080/x'],
    ['http://example.com', 'http://example.com'],
    ['about:blank', 'about:blank'],
    ['file:///etc/passwd', null],
    ['javascript:alert(1)', null],
    ['chrome://settings', null],
    ['two words', null],
    ['', null],
  ]
  for (const [typed, want] of cases) assert.equal(webAddress(typed), want, typed)
})

test('every event the app sends is read back as it was sent', () => {
  const mouse = { type: 'mouse', x: 1, y: 2, button: 'left', buttons: 1, clickCount: 1, modifiers: 0, deltaX: 0, deltaY: 3 } as const
  const sent: Input[] = [
    ...(['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel'] as const).map(event => ({ ...mouse, event })),
    { type: 'key', isDown: true, key: 'a', code: 'KeyA', keyCode: 65, modifiers: 2 },
    { type: 'text', text: 'x' },
    { type: 'navigate', url: 'https://example.com' },
    { type: 'back' },
    { type: 'forward' },
    { type: 'tab', id: 't' },
    { type: 'dialog', isAccepted: true },
    { type: 'size', width: 1, height: 1, pixelWidth: 2, pixelHeight: 2 },
  ]
  for (const input of sent) assert.deepEqual(readInput(JSON.parse(JSON.stringify(input))), input)
})

test('input keeps only known fields, and unknown events are refused', () => {
  assert.equal(readInput({ type: 'evaluate', expression: '1' }), null)
  assert.equal(readInput({ type: 'mouse', event: 'toString' }), null)
  assert.equal(readInput({ type: 'navigate', url: 'file:///x' }), null)
  assert.equal(readInput({ type: 'size', width: 0, height: 10, pixelWidth: 1, pixelHeight: 1 }), null)
  assert.deepEqual(readInput({ type: 'reload', extra: 1 }), { type: 'reload' })
  assert.deepEqual(readInput({ type: 'mouse', event: 'mousePressed', x: -4, y: 'a', button: 'sideways', method: 'x' }), { type: 'mouse', event: 'mousePressed', x: 0, y: 0, button: 'none', buttons: 0, clickCount: 0, modifiers: 0, deltaX: 0, deltaY: 0 })
})

test('a letter types itself, and with Ctrl it runs an editing command instead', () => {
  const key = (k: string, modifiers = 0) => keyEvent({ type: 'key', isDown: true, key: k, code: '', keyCode: 0, modifiers })
  assert.deepEqual([key('h').type, key('h').text], ['keyDown', 'h'])
  assert.equal(key('Enter').text, '\r')
  assert.deepEqual([key('a', 2).type, key('a', 2).text, key('a', 2).commands], ['rawKeyDown', undefined, ['selectAll']])
  assert.deepEqual(key('z', 10).commands, ['redo'])
  assert.equal(key('ArrowLeft').type, 'rawKeyDown')
})
