import assert from 'node:assert/strict'
import { test } from 'node:test'
import { h, options, render } from 'preact'
import { State } from './api.ts'
import { HIDDEN_EVERY_MS, useChangesBeat } from './changesbeat.ts'
import { useSync } from './effects.ts'

Object.assign(options, { requestAnimationFrame: (draw: () => void) => void setImmediate(draw) })

test('hidden changes are read when the agent rests and now and then while it works, shown ones on each step', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let reads = 0
  let now: { cmd: string; state: State; isShown: boolean } = { cmd: 'New session', state: State.Idle, isShown: false }
  const Part = ({ cmd, state, isShown }: typeof now) => {
    const beat = useChangesBeat({ cmd, state }, isShown)
    useSync(() => {
      reads++
      return null
    }, [beat])
    return null
  }
  const root = { nodeType: 1, childNodes: [], firstChild: null, namespaceURI: 'http://www.w3.org/1999/xhtml' } as object as Element
  const readsBy = async (act: () => void): Promise<number> => {
    const before = reads
    act()
    // ast-grep-ignore: await-in-loop
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r))
    return reads - before
  }
  const see = (next: Partial<typeof now>) =>
    readsBy(() => {
      now = { ...now, ...next }
      render(h(Part, now), root)
    })
  const pass = (ms: number) => readsBy(() => t.mock.timers.tick(ms))

  assert.equal(await see({}), 1, 'once when the session opens')
  assert.equal(await see({ cmd: 'Thinking…', state: State.Working }), 0)
  assert.equal(await see({ cmd: 'Bash(npm test)' }), 0)
  assert.equal(await see({ cmd: 'Thinking…' }), 0)
  assert.equal(await pass(HIDDEN_EVERY_MS - 1), 0)
  assert.equal(await pass(1), 1, 'the steps since the last read, in one read, though it says the same again')
  assert.equal(await pass(HIDDEN_EVERY_MS * 3), 0, 'nothing ran since')
  assert.equal(await see({ cmd: 'Edit(a.ts)' }), 0)
  assert.equal(await see({ cmd: 'Fixed.', state: State.Done }), 1, 'at once when it stops')
  assert.equal(await pass(HIDDEN_EVERY_MS * 3), 0, 'a resting agent changes nothing')

  assert.equal(await see({ cmd: 'Edit(b.ts)', state: State.Working }), 0)
  assert.equal(await see({ isShown: true }), 1, 'at once when shown')
  assert.equal(await see({ cmd: 'Thinking…' }), 1)
  assert.equal(await see({ cmd: 'Edit(c.ts)' }), 1)
  assert.equal(await see({ isShown: false }), 0)
  assert.equal(await see({ isShown: true }), 1, 'at once when shown again, also with no step since')
  render(null, root)
})
