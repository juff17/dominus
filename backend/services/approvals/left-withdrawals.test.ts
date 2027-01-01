import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { Fields, Logger } from '../../core/log.ts'
import { takeWithdrawals } from './left-withdrawals.ts'
import type { Withdrawal } from './watched.ts'

function standing(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'withdrawals-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const said: [string, Fields | undefined][] = []
  const note = (message: string, fields?: Fields) => void said.push([message, fields])
  const log = { debug: note, info: note, warn: note } as Logger
  const asked: [Withdrawal, number | undefined][] = []
  const store = {
    withdraw: (w: Withdrawal, before?: number) => {
      asked.push([w, before])
      return ['a', 'b']
    },
  }
  return { folder, said, asked, take: (at = folder) => takeWithdrawals(store, log, at), put: (name: string, text: string) => writeFileSync(join(folder, name), text) }
}

const ALL = { what: 'everything', pr: 'github.com/jd/gizmo#7' }

test('a withdrawal left while dominusd was down is done once, as of when it was left, and its file goes', t => {
  const s = standing(t)
  s.put('one.json', JSON.stringify({ at: 5, withdrawal: ALL }))
  s.put('one.json.tmp', 'half')
  assert.deepEqual(s.take(), ['a', 'b'])
  assert.deepEqual(s.asked, [[ALL, 5]])
  assert.deepEqual(readdirSync(s.folder), ['one.json.tmp'])
  assert.deepEqual(s.said, [['withdrawal taken in', { what: 'everything', gone: 2 }]])
  assert.deepEqual(s.take(), [])
})

test('one that can’t be read is kept and logged, and the next is still done', t => {
  const s = standing(t)
  s.put('a.json', '{"at":')
  s.put('b.json', JSON.stringify({ at: 'five', withdrawal: ALL }))
  s.put('c.json', JSON.stringify({ at: 6, withdrawal: ALL }))
  assert.deepEqual(s.take(), ['a', 'b'])
  assert.deepEqual(s.asked, [[ALL, 6]])
  assert.deepEqual(readdirSync(s.folder).sort(), ['a.json', 'b.json'])
  assert.deepEqual(s.said.filter(([m]) => m === 'withdrawal unreadable').map(([, f]) => f?.path), ['a.json', 'b.json'].map(n => join(s.folder, n)))
})

test('no folder is no withdrawals, and one that can’t be listed is an error', t => {
  const s = standing(t)
  assert.deepEqual(s.take(join(s.folder, 'none')), [])
  s.put('file', '')
  assert.throws(() => s.take(join(s.folder, 'file')), /ENOTDIR/)
})
