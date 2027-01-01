import assert from 'node:assert/strict'
import { test } from 'node:test'
import { offerTyper } from './offertyper.ts'
import type { Typer } from './terminal.tsx'

const AGAIN_MS = 5000
function pane(name: string, typers: { now: Typer | null; by: string }) {
  let refuse = (_: Error): void => {}
  const type: Typer = () => new Promise((_, no) => void (refuse = no))
  const leave = offerTyper(
    t => {
      typers.now = t
      typers.by = t ? name : ''
    },
    type,
    AGAIN_MS,
  )
  return { leave, refuse: () => refuse(new Error('Its terminal shows a menu')) }
}

test('a typer that fails is offered again after a while, not at once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const typers = { now: null as Typer | null, by: '' }
  const prod = pane('prod-1', typers)
  const sending = typers.now?.('look')
  typers.now = null
  prod.refuse()
  await assert.rejects(async () => sending, /shows a menu/)
  t.mock.timers.tick(AGAIN_MS - 1)
  assert.equal(typers.now, null)
  t.mock.timers.tick(1)
  assert.notEqual(typers.now, null)
  prod.leave()
  assert.equal(typers.now, null)
})

test('a send that fails after its pane is gone does not take the place of the next pane’s typer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const typers = { now: null as Typer | null, by: '' }
  const prod = pane('prod-1', typers)
  const sending = typers.now?.('look')
  prod.leave()
  pane('stage-1', typers)
  prod.refuse()
  await assert.rejects(async () => sending, /shows a menu/)
  t.mock.timers.tick(AGAIN_MS * 2)
  assert.equal(typers.by, 'stage-1')
})
