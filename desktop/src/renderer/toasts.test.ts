import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isShown, toasts } from './toasts.ts'

function clock() {
  let now = 0
  const due = new Map<number, { at: number; fn: () => void }>()
  let next = 0
  return {
    timers: {
      set: ((fn: () => void, ms: number) => {
        due.set(++next, { at: now + ms, fn })
        return next
      }) as unknown as typeof setTimeout,
      clear: ((id: number) => void due.delete(id)) as unknown as typeof clearTimeout,
    },
    pass(ms: number) {
      now += ms
      for (const [id, t] of [...due]) {
        if (t.at <= now) {
          due.delete(id)
          t.fn()
        }
      }
    },
  }
}

test('a toast closes after its time, and an empty message shows none', () => {
  const c = clock()
  const t = toasts(() => {}, 5000, c.timers)
  t.say({ isOk: true, message: '' })
  assert.equal(t.current(), null)
  t.say({ isOk: true, message: 'Opened' })
  c.pass(4999)
  assert.equal(t.current()?.message, 'Opened')
  c.pass(1)
  assert.equal(t.current(), null)
})

test('a toast stays while the pointer is over it, and gets its full time once it leaves', () => {
  const c = clock()
  let changes = 0
  const t = toasts(() => changes++, 5000, c.timers)
  t.say({ isOk: true, message: 'Opened https://x.dev/1' })
  c.pass(3000)
  t.hold(true)
  c.pass(60_000)
  assert.equal(t.current()?.message, 'Opened https://x.dev/1')
  t.say({ isOk: false, message: 'Second' })
  c.pass(60_000)
  assert.equal(t.current()?.message, 'Second', 'a new toast under the pointer is held too')
  t.hold(false)
  c.pass(4999)
  assert.equal(t.current()?.message, 'Second')
  c.pass(1)
  assert.equal(t.current(), null)
  assert.equal(changes, 3)
})

test('a newer toast gets its own time, not what was left of the one before', () => {
  const c = clock()
  const t = toasts(() => {}, 5000, c.timers)
  t.say({ isOk: true, message: 'One' })
  c.pass(4000)
  t.say({ isOk: true, message: 'Two' })
  c.pass(4000)
  assert.equal(t.current()?.message, 'Two')
  c.pass(1000)
  assert.equal(t.current(), null)
})

test('a toast with an action stays 8 seconds, and closes at once when told to', () => {
  const c = clock()
  const t = toasts(() => {}, 5000, c.timers)
  const action = { name: 'Undo', run: () => {} }
  t.say({ isOk: true, message: 'Notes removed.', action })
  c.pass(7999)
  assert.equal(t.current()?.action, action)
  c.pass(1)
  assert.equal(t.current(), null)
  t.say({ isOk: true, message: 'Todo removed.', action })
  t.close()
  assert.equal(t.current(), null)
  t.say({ isOk: true, message: 'Opened' })
  c.pass(4999)
  assert.equal(t.current()?.message, 'Opened')
})

test('a failure you can go back to returns once what replaced it closes, unless it was settled meanwhile', () => {
  const c = clock()
  const t = toasts(() => {}, 5000, c.timers)
  const action = { name: 'Show it', run: () => {} }
  t.say({ isOk: false, message: 'Push failed', about: 'a', action })
  t.say({ isOk: false, message: 'Reply failed', about: 'b', action })
  t.say({ isOk: true, message: 'Posted' })
  assert.equal(t.current()?.message, 'Posted')
  t.forget('a')
  assert.equal(t.current()?.message, 'Posted')
  c.pass(5000)
  assert.equal(t.current()?.message, 'Reply failed')
  c.pass(7999)
  assert.equal(t.current()?.message, 'Reply failed', 'it gets its whole time again')
  t.say({ isOk: true, message: 'Posted' })
  t.close()
  assert.equal(t.current()?.message, 'Reply failed')
  t.forget('b')
  assert.equal(t.current(), null)
})

test('the timers are called bare, as the browser needs of setTimeout', () => {
  const t = toasts(() => {}, 5000, {
    set: function (this: unknown) {
      if (this !== undefined) throw new TypeError('Illegal invocation')
      return 1
    } as unknown as typeof setTimeout,
    clear: function (this: unknown) {
      if (this !== undefined) throw new TypeError('Illegal invocation')
    } as unknown as typeof clearTimeout,
  })
  t.say({ isOk: true, message: 'Opened' })
  t.hold(true)
  t.hold(false)
  assert.equal(t.current()?.message, 'Opened')
})

test('with toasts turned off, only one that can be undone shows, and no failure does', () => {
  const action = { name: 'Undo', run: () => {} }
  const ok = { id: 1, isOk: true, message: 'Widget removed' }
  assert.equal(isShown(ok, false), true)
  assert.equal(isShown(ok, true), false)
  assert.equal(isShown({ ...ok, action }, true), true)
  assert.equal(isShown({ ...ok, isOk: false, action }, true), false)
})
