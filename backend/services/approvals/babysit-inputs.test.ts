import assert from 'node:assert/strict'
import { test } from 'node:test'
import { git } from '../../../tests/fixtures/proposals/fake-forge.ts'

import { BABYSIT_KINDS, handBack, savedNotes } from './babysit.ts'
import type { Stored } from './types.ts'
import { ProposeError } from './types.ts'
import { COMMENT_55, GH_SHA, GH_URL, GL_SHA, box, pushable, refused } from './babysit-fixture.test.ts'

test('a reply that lacks its thread or body, or has a briefing that is no text, is refused and names the field', async t => {
  const b = box(t, COMMENT_55)
  const ask = (more: object) => b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55', body: 'Fixed', ...more })
  const names = (field: string, message: RegExp) => (e: unknown) => refused('invalid', message)(e) && e instanceof ProposeError && e.field === field
  await Promise.all([undefined, '', 55].map(threadId => assert.rejects(ask({ threadId }), names('threadId', /needs threadId and body/))))
  await Promise.all([undefined, '', 1].map(body => assert.rejects(ask({ body }), names('body', /needs threadId and body/))))
  await assert.rejects(ask({ briefing: 1 }), names('briefing', /must be text/))
  assert.equal('briefing' in (await ask({ briefing: null })), false)
})

test('a push refuses lists in another shape, even when only one item is wrong', async t => {
  const b = box(t, COMMENT_55)
  const { clone } = pushable(b)
  const ask = (more: object) => b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, ...more })
  const sha = 'abc1234'
  const bad: [object, RegExp][] = [
    ...['lint', {}, [{ name: 'lint' }, null], [{ name: 'lint' }, { name: 1 }]].map((checks): [object, RegExp] => [{ checks }, /checks is a list of/]),
    ...['x', [{ sha, note: 'n' }, null], [{ sha, note: 'n' }, { sha: 1, note: 'n' }], [{ sha: '', note: 'n' }], [{ sha, note: 1 }]].map((commitNotes): [object, RegExp] => [{ commitNotes }, /commitNotes is a list of/]),
    ...['rc:55', ['rc:55', ''], ['rc:55', 1], Array.from({ length: 51 }, () => 'rc:55')].map((comments): [object, RegExp] => [{ reason: 'review', comments }, /comments is a list of at most 50/]),
    ...[1, 'because'].map((reason): [object, RegExp] => [{ reason }, /reason is one of/]),
    [{ handoff: 1 }, /handoff must be text/],
  ]
  await Promise.all(bad.map(([more, message]) => assert.rejects(ask(more), refused('invalid', message), JSON.stringify(more))))
})

test('a push takes what is at each limit, and what is left out or null as nothing', async t => {
  const b = box(t, COMMENT_55)
  const { clone } = pushable(b)
  const ask = (more: object) => b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, ...more })
  const p = await ask({ checks: null, commitNotes: null, comments: null, handoff: null, reason: '' })
  assert.deepEqual([p.checks, 'handoff' in p, 'reason' in p, 'authors' in p, p.isWatched], [[], false, false, false, true])
  const most = await ask({ handoff: 'x'.repeat(1200), reason: 'review', comments: Array.from({ length: 50 }, () => 'rc:55') })
  assert.deepEqual([String(most.handoff).length, most.reason, most.authors], [1200, 'review', ['alice']])
})

test('a push whose commits to take off changed since it was shown is refused', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  await Promise.all([[{ sha: GH_SHA }], [{ sha: GH_SHA }, { sha: GL_SHA }]].map(removes => assert.rejects(b.approve({ ...p, removes }), /would take off the branch changed/)))

  git(clone, 'reset', '-q', '--hard', 'HEAD~2')
  git(clone, 'commit', '-q', '--amend', '--allow-empty', '-m', 'base, redone')
  const amended = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.equal((amended.removes as unknown[]).length, 1)
  await assert.rejects(b.approve({ ...amended, removes: [{ sha: GH_SHA }] }), /would take off the branch changed/, 'as many, but another one')
})

test('a commit is dropped when any sha asked for names it, and only a push drops commits', () => {
  const p = { kind: 'push', commits: [{ sha: GH_SHA }, { sha: GL_SHA }] } as unknown as Stored
  assert.deepEqual(handBack(p, [GH_SHA.slice(0, 7), 'fffffff'])?.extra, { drop: [GH_SHA] })
  assert.equal(handBack(p, ['']), null)
  assert.equal(handBack({ ...p, kind: 'reply' }, [GH_SHA]), null)
})

test('a reply may be edited before it goes, a push and a move may not', () => {
  assert.deepEqual(BABYSIT_KINDS.map(k => [k.kinds[0], k.isEditable]), [['reply', true], ['push', false], ['move', false]])
})

test('no notes are read for a session whose name could leave their folder', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  b.notes({ worktree: clone }, GH_URL, '')
  assert.deepEqual(savedNotes(b.env, GH_URL, ''), {}, 'a file with no session in its name is nobody’s')
  assert.deepEqual(savedNotes(b.env, GH_URL, 'x/../github.com_jd_gizmo_91.s1'), {}, 'a session that leads to another’s file')
  assert.equal(savedNotes(b.env, GH_URL, 's1').worktree, clone)
})
