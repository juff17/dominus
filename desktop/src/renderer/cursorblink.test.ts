import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blinkCursor } from './cursorblink.ts'

function terminal() {
  const classes = new Set<string>()
  const classList = { toggle: (name: string, isOn: boolean) => void (isOn ? classes.add(name) : classes.delete(name)), remove: (name: string) => void classes.delete(name) }
  const textarea = new EventTarget() as HTMLTextAreaElement
  const drawn = new Set<(rows: { start: number; end: number }) => void>()
  const onRender = (hear: (rows: { start: number; end: number }) => void) => {
    drawn.add(hear)
    return { dispose: () => void drawn.delete(hear) }
  }
  const active = { baseY: 100, cursorY: 5, viewportY: 100 }
  const end = blinkCursor({ textarea, onRender, buffer: { active } }, { classList } as unknown as HTMLElement)
  return { end, active, isOff: () => classes.has('cursor-off'), draws: (start: number, last: number) => drawn.forEach(hear => hear({ start, end: last })), tell: (type: 'focus' | 'blur') => void textarea.dispatchEvent(new Event(type)) }
}

test('the cursor of the terminal with the focus is on for half a second and off for half a second', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const term = terminal()
  const seen = () => {
    t.mock.timers.tick(500)
    return term.isOff()
  }
  assert.deepEqual([seen(), seen()], [false, false], 'nothing blinks without the focus')
  term.tell('focus')
  assert.equal(term.isOff(), false)
  assert.deepEqual([seen(), seen(), seen()], [true, false, true])
  term.tell('blur')
  assert.deepEqual([term.isOff(), seen(), seen()], [false, false, false])
})

test('the cursor stays on while its own line is drawn, as it is while you type', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const term = terminal()
  term.tell('focus')
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(400)
    assert.equal(term.isOff(), false)
    term.draws(5, 5)
  }
  t.mock.timers.tick(400)
  term.draws(6, 9)
  t.mock.timers.tick(100)
  assert.equal(term.isOff(), true, 'other lines, such as a spinner, leave its rhythm alone')
  term.active.viewportY = 98
  term.draws(5, 5)
  assert.equal(term.isOff(), true, 'scrolled up, its line is two rows further down')
  term.draws(7, 7)
  assert.equal(term.isOff(), false)
  term.end()
  t.mock.timers.tick(2000)
  assert.equal(term.isOff(), false)
})
