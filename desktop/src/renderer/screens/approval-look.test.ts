import assert from 'node:assert/strict'
import { test } from 'node:test'

import { aboutOf, actionLine, drafts, forgetTyped, handedGroups, lookOfApproval, maySkipShots, nameOfApproval, pictures, shotsLabel, takesPaste, typedInto, withPasted, withoutPasted } from './approval-look.ts'
import { STATE, Tone } from '../states.ts'

test('an approval that failed looks failed, and one that waits shows its kind and that it needs you', () => {
  assert.equal(lookOfApproval({ kind: 'push', status: 'failed' }), STATE.failed)
  const waiting = lookOfApproval({ kind: 'push', status: 'pending' })
  assert.deepEqual([waiting.glyph, waiting.name], ['↑', STATE.needs.name])
  assert.equal(waiting.tone, Tone.Warn)
})

test('an approval being sent turns the grey working ring, also when it is tried again after a failure', () => {
  const sending = lookOfApproval({ kind: 'push', status: 'pending', isRunning: true })
  assert.deepEqual([sending.glyph, sending.tone], ['✻', Tone.Quiet])
  assert.deepEqual(lookOfApproval({ kind: 'push', status: 'failed', isRunning: true }), sending)
})

test('a hand-back whose session wasn’t told is listed apart, first, and never as one its session does now', () => {
  const told: { id: string; isUntold?: true } = { id: 'a' }
  const untold = { id: 'b', isUntold: true as const }
  assert.deepEqual(handedGroups([told, untold]), [
    { name: 'its session wasn’t told', items: [untold] },
    { name: 'its session does it now', items: [told] },
  ])
  assert.deepEqual(handedGroups([]), [])
})

test('an approval is titled by its PR or ticket, with what it does under it', () => {
  const headline = { subject: 'AB-80', action: 'Rebase', detail: 'onto main (+3), 2 commits', ref: '#42' }
  const push = { kind: 'push', title: 'old', headline, about: { ref: '#42', title: 'Clearer names' } }
  assert.deepEqual([aboutOf(push), actionLine(push)], ['#42: Clearer names', 'Rebase · onto main (+3), 2 commits'])
  const work = { repo: 'dominus', forge: 'github', mr: null, ticket: '', branch: 'names', base: 'main', worktree: '', agent: '' }
  const open = { kind: 'open', title: 'old', headline: { ...headline, action: 'Open PR', detail: 'Clearer names' }, about: { ref: '', title: 'Clearer names' }, work }
  assert.deepEqual([aboutOf(open), actionLine(open)], ['Clearer names', 'Open PR · into main'])
  const general = { kind: 'general', title: 'Comment on the PR', headline: null, about: { ref: '#42', title: '' } }
  assert.deepEqual([aboutOf(general), actionLine(general)], ['#42', 'Comment on the PR'])
  assert.equal(aboutOf({ kind: 'push', title: 'AB-80 · Push', headline: null }), 'AB-80 · Push')
})

test('a message about an approval names its PR or ticket and what it does, once', () => {
  const headline = { subject: 'AB-80', action: 'Push', detail: '2 commits', ref: '#42' }
  assert.equal(nameOfApproval({ kind: 'push', title: 'old', headline, about: { ref: '#42', title: 'Clearer names' } }), '#42: Clearer names · Push')
  assert.equal(nameOfApproval({ kind: 'push', title: 'Push 2 commits', headline: null }), 'Push 2 commits')
})

test('screenshots say whether approving posts them, because GitHub takes them only with write access', () => {
  assert.equal(shotsLabel({ isShownOnly: false, images: ['a.png'] }), 'Screenshots it will attach')
  assert.equal(shotsLabel({ isShownOnly: true, images: ['a.png'] }), 'Screenshots only you see, GitHub takes none from you here')
  assert.equal(shotsLabel({ isShownOnly: false, images: ['a.png'] }, true), 'Screenshots only you see')
  assert.equal(shotsLabel({ isShownOnly: false, images: ['flow.mp4'] }), 'Videos it will attach')
  assert.equal(shotsLabel({ isShownOnly: false, images: ['a.png', 'flow.webm'] }), 'Screenshots and videos it will attach')
})

test('only a push or a new PR that would post screenshots lets you leave them out', () => {
  const p = { kind: 'open', isShownOnly: false, images: ['/s/a.png'], status: 'pending' }
  for (const more of [{}, { kind: 'push' }, { status: 'failed' }]) assert.equal(maySkipShots({ ...p, ...more }), true, JSON.stringify(more))
  for (const more of [{ kind: 'comment' }, { isShownOnly: true }, { images: [] }, { status: 'done' }]) assert.equal(maySkipShots({ ...p, ...more }), false, JSON.stringify(more))
})

test('a pasted picture goes where the cursor was, and removing it takes out each mention of it', () => {
  const body = 'See this. Thanks'
  const pasted = withPasted(body, [9, 9], ['/s/images/comment/image-1.png', '/s/images/comment/image-2.png'])
  assert.equal(pasted, 'See this.\n![](image-1.png)\n![](image-2.png) Thanks', 'on a line of its own')
  assert.equal(withPasted('abcdef', [1, 3], ['/x/a.png']), 'a\n![](a.png)def', 'it replaces the selection')
  assert.equal(withPasted('', [0, 0], ['/x/a.png']), '![](a.png)')
  assert.equal(withoutPasted(pasted, '/s/images/comment/image-1.png'), 'See this.\n![](image-2.png) Thanks')
  assert.equal(withoutPasted('![a](image-1.png) ![b](image-1xpng)', '/x/image-1.png'), ' ![b](image-1xpng)', 'a dot in the name is only a dot')
})

test('only an editable PR comment or reply that GitHub takes pictures for takes a paste', () => {
  const p = { kind: 'comment', isEditable: true, isShownOnly: false, status: 'pending' }
  assert.equal(takesPaste(p), true)
  for (const other of [{ kind: 'jira' }, { kind: 'push' }, { isShownOnly: true }, { isEditable: false }, { status: 'done' }]) assert.equal(takesPaste({ ...p, ...other }), false, JSON.stringify(other))
})

test('approving sends the text and pictures as they are at that moment, and nothing once they are forgotten', () => {
  assert.deepEqual(typedInto('p1'), {})
  drafts.set('p1', 'First try')
  assert.deepEqual(typedInto('p1'), { body: 'First try' })
  drafts.set('p1', 'Second try\n![](image-2.png)')
  pictures.set('p1', { added: [{ n: 2, path: '/s/images/comment/image-2.png', url: 'blob:2' }], removed: ['/s/images/comment/image-1.png'] })
  assert.deepEqual(typedInto('p1'), { body: 'Second try\n![](image-2.png)', images: ['/s/images/comment/image-2.png'], dropImages: ['/s/images/comment/image-1.png'] })
  assert.deepEqual(typedInto('p2'), {}, 'another approval has its own')
  forgetTyped('p1')
  assert.deepEqual(typedInto('p1'), {})
})
