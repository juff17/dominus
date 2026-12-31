import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { logger } from '../../../core/log.ts'
import { takeWithdrawals } from '../../approvals/left-withdrawals.ts'
import { watched } from '../../approvals/watched.ts'
import { dropNote } from '../../workspace/public.ts'
import { type Desk, Unreachable, leaveNote, leaveUnsent, notesLeft, withdrawn } from './desk.ts'
import { type Box, box } from './fixtures/box.ts'
import { localDesk } from './fixtures/desk.ts'

let b: Box
let undo: () => void
const quiet = { info: () => {}, warn: () => {} }
const notes = (): string[] => readdirSync(join(b.root, 'state', 'dominus', 'notes'))
const titleOf = (name: string): string => JSON.parse(readFileSync(join(b.root, 'state', 'dominus', 'notes', name), 'utf8')).title
const lost = (): never => {
  throw new Unreachable('socket hang up')
}

before(() => {
  b = box('desk')
  undo = b.apply()
})
after(() => {
  undo()
  b.cleanup()
})
const NOTES: [string, Pick<Desk, 'note'>][] = [
  ['dominusd saved it but its answer was lost', { note: async (...a) => localDesk().note(...a).then(lost) }],
  ['dominusd was not reached', { note: async () => lost() }],
]
for (const [how, desk] of NOTES)
  test(`a note is there once when ${how}`, async () => {
    leaveNote(desk, how, 'unit failed', quiet)
    await notesLeft()
    const mine = notes().filter(n => titleOf(n) === how)
    assert.equal(mine.length, 1)
    dropNote(mine[0].replace(/\.json$/, ''))
  })

test('a note still on its way when the watcher is stopped is left as a file, and only once', async () => {
  let answer = () => {}
  leaveNote({ note: () => new Promise<void>(resolve => (answer = resolve)) }, 'on its way', '', quiet)
  leaveUnsent()
  leaveUnsent()
  assert.equal(notes().filter(n => titleOf(n) === 'on its way').length, 1)
  answer()
  await notesLeft()
  assert.equal(notes().filter(n => titleOf(n) === 'on its way').length, 1)
})

test('what a watcher could not withdraw is withdrawn once Dominus is back, but nothing proposed since', async () => {
  const pr = { key: 'github.com/jd/gizmo#91' }
  const folder = (name: string) => join(b.root, 'state', 'dominus', name)
  mkdirSync(folder('approvals'), { recursive: true })
  const propose = (id: string, more: object) => writeFileSync(join(folder('approvals'), `${id}.json`), JSON.stringify({ id, status: 'pending', at: 1, title: id, pr, ...more }))
  propose('old-deploy', { kind: 'deploy', job: { id: '7', sha: 'a' } })
  propose('a-push', { kind: 'push' })
  const desk = { withdraw: async () => lost() }
  const log = logger('test')
  assert.deepEqual(await withdrawn(desk, { what: 'older', pr: pr.key, head: 'b' }, log), [])
  await withdrawn(desk, { what: 'older', pr: pr.key, head: 'b' }, log)
  await withdrawn(desk, { what: 'question', proposalId: 'a-push' }, log)
  assert.equal(readdirSync(folder('withdrawals')).length, 1, 'the question is asked again by itself')
  assert.deepEqual(takeWithdrawals(watched(), log), ['old-deploy'])
  await withdrawn(desk, { what: 'everything', pr: pr.key }, log)
  propose('since', { kind: 'push', at: Date.now() + 60_000 })
  writeFileSync(join(folder('withdrawals'), 'junk.json'), '{"at":1,"withdrawal":{"what":"all"}}')
  assert.deepEqual(takeWithdrawals(watched(), log), ['a-push'])
  assert.deepEqual([readdirSync(folder('approvals')), readdirSync(folder('withdrawals'))], [['since.json'], ['junk.json']])
})
