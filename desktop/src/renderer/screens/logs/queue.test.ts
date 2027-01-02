import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROD, STAGE } from '../../../../../tests/fixtures/names.ts'
import { MaybeSent } from '../../notsent.ts'
import type { Typer } from '../terminal.tsx'
import { queueOf, sendFirst, sendTo } from './queue.ts'

const texts = (env: string) => queueOf(env).map(w => w.text)

function typing() {
  const typed: string[] = []
  const failed: string[] = []
  let why: Error | null = null
  const type: Typer = async text => {
    typed.push(text)
    if (why) throw why
  }
  return { typed, failed, says: (err: Error | null) => void (why = err), send: (env: string) => sendFirst(env, type, (next, err) => void failed.push(`${next.text}: ${(err as Error).message}`)) }
}

test('a text the chat refuses stays first in line and goes when the chat takes it', async () => {
  const t = typing()
  sendTo(PROD, 'one', true)
  sendTo(PROD, 'two', true)
  t.says(new Error('it shows a menu'))
  await t.send(PROD)
  assert.deepEqual([texts(PROD), t.failed], [['one', 'two'], ['one: it shows a menu']])
  t.says(null)
  await t.send(PROD)
  await t.send(PROD)
  assert.deepEqual([texts(PROD), t.typed], [[], ['one', 'one', 'two']])
})

test('a text that may have arrived leaves the line, so it is never sent a second time', async () => {
  const t = typing()
  sendTo(PROD, 'half way', true)
  sendTo(PROD, 'after it', true)
  t.says(new MaybeSent('it is typed there'))
  await t.send(PROD)
  t.says(null)
  await t.send(PROD)
  assert.deepEqual([t.typed, t.failed, texts(PROD)], [['half way', 'after it'], ['half way: it is typed there'], []])
})

test('a text on its way is not sent again by a screen opened meanwhile, and another environment does not wait for it', async () => {
  const arrived = Promise.withResolvers<void>()
  const typed: string[] = []
  const slow: Typer = text => {
    typed.push(text)
    return arrived.promise
  }
  const t = typing()
  sendTo(PROD, 'slow', true)
  sendTo(STAGE, 'other', true)
  const sent = sendFirst(PROD, slow, () => assert.fail('it arrives'))
  await t.send(PROD)
  await t.send(STAGE)
  arrived.resolve()
  await sent
  assert.deepEqual([typed, t.typed, texts(PROD), texts(STAGE)], [['slow'], ['other'], [], []])
})
