import assert from 'node:assert/strict'
import { test } from 'node:test'
import { heldFrom, mouseSteadier, steadyMouse } from './mouse.ts'

const RESET = '\x1b[?1006l\x1b[?1000l\x1b[?1002l\x1b[?1003l'
const TO_DRAG = `${RESET}\x1b[?1006h\x1b[?1000h\x1b[?1002h`
const TO_ANY = `${TO_DRAG}\x1b[?1003h`

test('a burst becomes the mode it ends in, and nothing else changes', () => {
  assert.equal(steadyMouse(`a${TO_DRAG}b`), 'a\x1b[?1006h\x1b[?1002hb')
  assert.equal(steadyMouse(TO_ANY), '\x1b[?1006h\x1b[?1003h')
  assert.equal(steadyMouse(RESET), RESET, 'mouse off stays off')
  assert.equal(steadyMouse('\x1b[31mred\x1b[0m'), '\x1b[31mred\x1b[0m')
})

test('a burst cut between two reads is held for its rest, wherever it is cut', () => {
  const whole = `before${TO_ANY}after`
  for (let cut = 1; cut < whole.length; cut++) {
    const out: string[] = []
    const s = mouseSteadier(t => out.push(t), 1000)
    s.push(whole.slice(0, cut))
    s.push(whole.slice(cut))
    s.flush()
    assert.equal(out.join(''), 'before\x1b[?1006h\x1b[?1003hafter', `cut at ${cut}`)
    assert.ok(!out.some(t => t.includes('\x1b[?1000h')), `no mode without drags passes, or xterm.js drops the drag and tmux stays in copy mode, cut at ${cut}`)
  }
})

test('what only looks like a burst start goes on once the next read shows it is not, or after a moment', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  assert.equal(heldFrom('abc\x1b['), 3)
  assert.equal(heldFrom('abc\x1b[31m'), 'abc\x1b[31m'.length)
  const out: string[] = []
  const s = mouseSteadier(t => out.push(t), 5)
  s.push('abc\x1b[')
  assert.deepEqual(out, ['abc'])
  s.push('31mX')
  assert.deepEqual(out, ['abc', '\x1b[31mX'])
  s.push(RESET)
  t.mock.timers.tick(4)
  assert.equal(out.length, 2, 'held until its time is up')
  t.mock.timers.tick(1)
  assert.deepEqual(out, ['abc', '\x1b[31mX', RESET], 'a reset with nothing after it goes on by itself')
})
