import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { CLONE_URL, PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import { clock, execWith, fakeForge, git, gitRepo } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { push } from './babysit.ts'
import { SAFE_GIT } from '../../core/git.ts'
import { type Exec, type Fetch, ProposeError, type Stored } from './types.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-description-'))

const OLD = 'Payouts retry once.\n\n## Why\n\nThey got lost.'
const NEW = 'Payouts retry three times.\n\n## Why\n\nThey got lost.'
type Side = { prUrl: string; remoteUrl: string; path: string; pr: (body: string) => object; sent: string; field: string }
const GITHUB: Side = { prUrl: pullUrl(7), remoteUrl: CLONE_URL, path: 'repos/jd/gizmo/pulls/7', pr: body => ({ body, head: { ref: 'feat', repo: { full_name: PROJECT } } }), sent: 'PATCH', field: 'body' }
const GITLAB: Side = { prUrl: 'https://gitlab.com/g/gizmo/-/merge_requests/9', remoteUrl: 'https://gitlab.com/g/gizmo.git', path: 'projects/g%2Fgizmo/merge_requests/9', pr: description => ({ description, source_branch: 'feat', source_project_id: 1, target_project_id: 1 }), sent: 'PUT', field: 'description' }
const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

function box(t: TestContext, on = GITHUB) {
  const root = mkdtempSync(join(tmpdir(), 'description-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { clone, remote, lease } = gitRepo(root)
  const forge = fakeForge({ [on.path]: on.pr(OLD) })
  const real = execWith(forge)
  const at = SAFE_GIT.length + 3
  const exec: Exec = async (args, opts) => (args[0] === 'git' && args[at] === 'remote' && args[at + 1] === 'get-url' ? { ok: true, out: `${on.remoteUrl}\n`, err: '', exit: 0 } : real(args, opts))
  const env = { HOME: root, XDG_CACHE_HOME: join(root, 'cache') }
  const propose = async (req: Record<string, unknown> = {}): Promise<Stored> => ({ ...(await push.build({ kind: 'push', prUrl: on.prUrl, worktree: clone, ...req }, { session: 's1', pane: '', tmux: '' }, { exec, fetch: noFetch, history: () => [], env })), id: 'p1', status: 'pending', at: 1, session: 's1' })
  const approve = (p: Stored) => push.run(p, { exec, fetch: noFetch, clock: clock(170), env })
  const sent = () => forge.calls.filter(c => c.method !== 'GET').map(c => [c.method, c.path, c.fields])
  return { clone, remote, lease, forge, propose, approve, sent, pushed: () => git(remote, 'rev-parse', 'feat') }
}

const refused = (message: RegExp) => (e: unknown) => e instanceof ProposeError && message.test(e.message)

test('a push with a body replaces the PR’s description, on GitHub and GitLab', async t => {
  for (const on of [GITHUB, GITLAB]) {
    const b = box(t, on)
    const p = await b.propose({ body: NEW })
    assert.equal(p.body, NEW)
    assert.deepEqual(b.sent(), [], 'nothing changes before approval')
    assert.match((await b.approve(p)).message, /^Pushed 2 commits to feat, now at [0-9a-f]{7}, and updated the description$/)
    assert.deepEqual(b.sent(), [[on.sent, on.path, { [on.field]: NEW }]])
    assert.equal(b.pushed(), p.head)
  }
})

test('a push without a body, or with the one the PR has, leaves the description alone', async t => {
  const b = box(t)
  assert.equal('body' in (await b.propose()), false)
  const same = await b.propose({ body: `${OLD.replaceAll('\n', '\r\n')}\n` })
  assert.equal('body' in same, false)
  await b.approve(same)
  assert.deepEqual(b.sent(), [])
})

test('a description someone edited since the proposal is never overwritten, and nothing is pushed', async t => {
  const b = box(t)
  const p = await b.propose({ body: NEW })
  b.forge.serve({ [GITHUB.path]: GITHUB.pr(`${OLD}\n\nReviewed by hand.`) })
  await assert.rejects(b.approve(p), /edited the PR’s description since the proposal, so nothing was pushed/)
  assert.deepEqual([b.sent(), b.pushed()], [[], b.lease])
})

test('a description that can’t be updated stops the push, and trying again after it went through only pushes', async t => {
  const b = box(t)
  b.forge.serve({ [`PATCH ${GITHUB.path}`]: { _exit: 1, _stderr: 'HTTP 502: Bad Gateway' } })
  const p = await b.propose({ body: NEW })
  await assert.rejects(b.approve(p), /description wasn’t updated, so nothing was pushed \(.*502/)
  assert.equal(b.pushed(), b.lease)
  b.forge.reset()
  b.forge.serve({ [GITHUB.path]: GITHUB.pr(NEW) })
  assert.match((await b.approve(p)).message, /and updated the description$/)
  assert.deepEqual([b.sent(), b.pushed()], [[], p.head])
})

test('a push refused after its description was updated says so, and trying again pushes', async t => {
  const b = box(t)
  const hook = join(b.remote, 'hooks', 'pre-receive')
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const p = await b.propose({ body: NEW })
  await assert.rejects(b.approve(p), /^Error: The description was updated, but the push failed \(.+\)\. Try again pushes it$/)
  assert.deepEqual([b.sent().length, b.pushed()], [1, b.lease])
  rmSync(hook)
  b.forge.serve({ [GITHUB.path]: GITHUB.pr(NEW) })
  await b.approve(p)
  assert.deepEqual([b.sent().length, b.pushed()], [1, p.head])
})

test('with nothing left to push, a new description goes out by itself', async t => {
  const b = box(t)
  git(b.clone, 'push', '-q', 'origin', 'HEAD:feat')
  await assert.rejects(b.propose(), refused(/Nothing to push/))
  await assert.rejects(b.propose({ body: OLD }), refused(/Nothing to push/))
  const p = await b.propose({ body: NEW })
  assert.equal(p.title, 'feat · Update description')
  assert.deepEqual((await b.approve(p)).message, 'Updated the description of #7')
  assert.deepEqual(b.sent(), [['PATCH', GITHUB.path, { body: NEW }]])
})

test('a new description is text, with only pictures that are already on the web', async t => {
  const b = box(t)
  for (const body of ['', ' ', 5]) await assert.rejects(b.propose({ body }), refused(/the whole new description/))
  await assert.rejects(b.propose({ body: `${NEW}\n\n![After](after.png)` }), refused(/after\.png isn’t on the web/))
  assert.ok((await b.propose({ body: `${NEW}\n\n![After](https://github.com/user-attachments/assets/1a2b)` })).body)
})
