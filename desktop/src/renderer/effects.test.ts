import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type ComponentChild, h, options, render } from 'preact'
import { useState } from 'preact/hooks'
import { changes, useAdjust, useDom, useRetry, useSync, useWhileShown } from './effects.ts'

Object.assign(options, { requestAnimationFrame: (draw: () => void) => void setImmediate(draw) })
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r))
}

function mount<P extends object>(Part: (p: P) => ComponentChild, props: P) {
  const root = { nodeType: 1, childNodes: [], firstChild: null, namespaceURI: 'http://www.w3.org/1999/xhtml' } as object as Element
  render(h(Part, props), root)
  return { draw: (next: P) => render(h(Part, next), root), end: () => render(null, root) }
}

test('useAdjust changes state before the component is drawn, and leaves typed text alone until its value changes', () => {
  const drawn: string[] = []
  let type = (_: string) => {}
  const Field = ({ value, other }: { value: string; other: number }) => {
    const [text, setText] = useState(value)
    type = setText
    useAdjust(() => setText(value), [value])
    useDom({ current: {} as Element }, () => void drawn.push(`${value}:${text}:${other}`), [value, text, other])
    return null
  }
  const at = mount(Field, { value: 'a', other: 1 })
  type('typed')
  at.draw({ value: 'a', other: 2 })
  at.draw({ value: 'b', other: 2 })
  assert.deepEqual(drawn, ['a:a:1', 'a:typed:2', 'b:b:2'])
})

test('useRetry reads again once when dominusd comes back, and only after a failed read', () => {
  let tries = 0
  const Part = ({ isUp, hasFailed }: { isUp: boolean; hasFailed: boolean }) => {
    useRetry(isUp, hasFailed, () => void tries++)
    return null
  }
  const at = mount(Part, { isUp: true, hasFailed: false })
  at.draw({ isUp: false, hasFailed: false })
  at.draw({ isUp: true, hasFailed: false })
  assert.equal(tries, 0)
  at.draw({ isUp: false, hasFailed: true })
  assert.equal(tries, 0)
  at.draw({ isUp: true, hasFailed: true })
  at.draw({ isUp: true, hasFailed: true })
  assert.equal(tries, 1)
})

test('useAdjust runs on the first render only when asked to', () => {
  const ran: string[] = []
  const Part = () => {
    useAdjust(() => ran.push('later'), [1])
    useAdjust(() => ran.push('at start'), [1], { isAtStart: true })
    return null
  }
  const at = mount(Part, {})
  at.draw({})
  assert.deepEqual(ran, ['at start'])
})

test('useSync undoes the last connection before the next, and when the component goes', async () => {
  const log: string[] = []
  const Part = ({ to }: { to: string }) => {
    useSync(() => {
      if (!to) return null
      log.push(`+${to}`)
      return () => void log.push(`-${to}`)
    }, [to])
    return null
  }
  const at = mount(Part, { to: 'a' })
  await settle()
  at.draw({ to: 'b' })
  await settle()
  at.draw({ to: '' })
  await settle()
  at.draw({ to: 'c' })
  await settle()
  at.end()
  await settle()
  assert.deepEqual(log, ['+a', '-a', '+b', '-b', '+c', '-c'])
})

test('useWhileShown runs what it is given until the component goes', async () => {
  const ran: string[] = []
  let run = (_: string) => {}
  const Part = () => {
    run = useWhileShown((x: string) => void ran.push(x))
    return null
  }
  const at = mount(Part, {})
  await settle()
  run('open')
  at.end()
  await settle()
  run('closed')
  assert.deepEqual(ran, ['open'])
})

test('changes draws every listener again on tell, also for a tell before it subscribed', async () => {
  const store = changes()
  let others = 0
  const other = mount(() => {
    store.useChanges()
    others++
    return null
  }, {})
  let value = 0
  const seen: number[] = []
  const Part = () => {
    store.useChanges()
    seen.push(value)
    return null
  }
  const at = mount(Part, {})
  value = 1
  store.tell()
  await settle()
  assert.equal(seen.at(-1), 1)
  value = 2
  store.tell()
  await settle()
  assert.equal(seen.at(-1), 2)
  assert.equal(others, 3)
  at.end()
  await settle()
  const drawn = seen.length
  store.tell()
  await settle()
  assert.equal(seen.length, drawn)
  assert.equal(others, 4)
  other.end()
})
