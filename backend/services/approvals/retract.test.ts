import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { postedComments, retractKinds } from './retract.ts'
import { type Fetch, OnlyUserError, OutdatedError, type ProposeCx, type Stored } from './types.ts'
import { LOGIN, pullUrl } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-retract-'))

const URL = pullUrl(91)
const GL_URL = 'https://gitlab.com/g/gizmo/-/merge_requests/5'
const GL_MR = 'projects/g%2Fgizmo/merge_requests/5'
const BODY = 'This retries a 4xx too.\n\nRetry 5xx only.'
const context = 'src/sync.ts:40 already skips a 4xx.'
const who = { session: 'review-91', pane: '', tmux: '' }
const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

type Gh = { mine?: boolean; body?: string; isResolved?: boolean; reactions?: number; replies?: { login: string; mine: boolean }[] }
const note = (id: number, login: string, mine: boolean, body: string, reactions = 0) => ({ databaseId: id, body, url: `${URL}#discussion_r${id}`, viewerDidAuthor: mine, author: { login }, reactions: { totalCount: reactions } })
const ghThread = (o: Gh = {}) => ({
  id: 'PRRT_1',
  isResolved: o.isResolved ?? false,
  path: 'src/sync.ts',
  line: null,
  originalLine: 42,
  comments: { nodes: [note(7, LOGIN, o.mine ?? true, o.body ?? BODY.replaceAll('\n', '\r\n'), o.reactions), ...(o.replies ?? []).map((r, i) => note(8 + i, r.login, r.mine, 'Hm.'))] },
})
const threads = (nodes: unknown[], next = '') => ({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: next !== '', endCursor: next }, nodes } } } } })

const glNote = (id: number, username: string, over: Record<string, unknown> = {}) => ({ id, body: BODY, author: { username }, system: false, resolved: false, position: { new_path: 'src/sync.ts', new_line: 42 }, ...over })
const glRoutes = (notes: unknown[], emoji: unknown[] = []) => ({
  user: { username: LOGIN },
  [GL_MR]: { source_branch: 'AB-9-retry' },
  [`${GL_MR}/discussions`]: [{ id: 'other', notes: [{ ...glNote(1, LOGIN), position: undefined }] }, { id: 'd1', notes }],
  [`${GL_MR}/notes/7/award_emoji`]: emoji,
})

function box(routes: Record<string, unknown>, posted: string[] = [BODY]) {
  const forge = fakeForge({ 'repos/jd/gizmo/pulls/91': { head: { ref: 'AB-39-fix' } }, ...routes })
  const exec = execWith(forge)
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => [], env: {} }
  const kinds = retractKinds(() => new Set(posted))
  const kindOf = (name: unknown) => {
    const kind = kinds.find(k => k.kinds.includes(String(name)))
    assert.ok(kind)
    return kind
  }
  const propose = async (kind: string, req: Record<string, unknown> = {}): Promise<Stored> =>
    ({ ...(await kindOf(kind).build({ kind, prUrl: URL, commentId: 'rc:7', context, ...(kind === 'resolve' ? { body: 'Fixed since.' } : {}), ...req }, who, cx)), id: 'p1', status: 'pending', at: 1, session: who.session }) as Stored
  const approve = (p: Stored) => kindOf(p.kind).run(p, { exec, fetch: noFetch, clock: clock(), env: {} })
  const list = (url = URL) => postedComments({ exec }, url, () => new Set(posted))
  const sent = () => forge.calls.filter(c => c.method !== 'GET' || c.fields.query?.startsWith('mutation'))
  return { forge, propose, approve, list, sent }
}

test('a wrong comment nobody answered waits with its text and the reason, then is deleted', async () => {
  const b = box({ graphql: threads([ghThread()]) })
  const p = await b.propose('delete')
  assert.deepEqual([p.kind, p.title, p.context, p.body, p.key], ['delete', 'AB-39 · Delete comment: src/sync.ts:42', context, undefined, 'retract:rc:7'])
  assert.deepEqual(p.thread, { id: 'rc:7', author: LOGIN, where: 'src/sync.ts:42', body: BODY.replaceAll('\n', '\r\n'), url: `${URL}#discussion_r7` })
  assert.deepEqual(b.sent(), [], 'nothing deleted before approval')
  assert.deepEqual(await b.approve(p), { message: 'Deleted the comment on src/sync.ts:42' })
  assert.deepEqual(b.sent().map(c => [c.method, c.path]), [['DELETE', 'repos/jd/gizmo/pulls/comments/7']])
})

test('one that no longer applies gets the reply in its thread, then the thread is resolved', async () => {
  const b = box({ graphql: threads([ghThread({ reactions: 1, replies: [{ login: LOGIN, mine: true }] })]) })
  const p = await b.propose('resolve')
  assert.equal(p.title, 'AB-39 · Resolve comment: src/sync.ts:42')
  await b.approve({ ...p, body: 'Fixed in 1a2b3c4.' })
  const [reply, resolve, ...rest] = b.sent()
  assert.deepEqual([reply.path, reply.fields.body], ['repos/jd/gizmo/pulls/91/comments/7/replies', 'Fixed in 1a2b3c4.'])
  assert.deepEqual([resolve.path, resolve.fields.id, rest.length], ['graphql', 'PRRT_1', 0])
})

test('a comment someone answered, read or resolved is not deleted, and one a person answered is not resolved either', async () => {
  const amy = { replies: [{ login: 'amy', mine: false }] }
  const own = { replies: [{ login: LOGIN, mine: true }] }
  for (const [kind, state, said] of [
    ['delete', amy, /@amy replied/],
    ['resolve', amy, /@amy replied/],
    ['delete', own, /has a reply/],
    ['delete', { reactions: 1 }, /reacted/],
    ['delete', { isResolved: true }, /already resolved/],
    ['resolve', { isResolved: true }, /already resolved/],
  ] as const)
    await assert.rejects(box({ graphql: threads([ghThread(state)]) }).propose(kind), said, `${kind} ${JSON.stringify(state)}`)
})

test('only a comment Dominus posted, as it posted it, can be taken back', async () => {
  const graphql = threads([ghThread()])
  await assert.rejects(box({ graphql }, ['Something else']).propose('delete'), /Dominus didn’t post rc:7/)
  await assert.rejects(box({ graphql: threads([ghThread({ mine: false })]) }).propose('delete'), /Dominus didn’t post rc:7/)
  await assert.rejects(box({ graphql: threads([ghThread({ body: 'Edited by hand.' })]) }).propose('delete'), /Dominus didn’t post rc:7/)
  await assert.rejects(box({ graphql }).propose('delete', { commentId: 'rc:8' }), /rc:8 starts no thread/)
  await assert.rejects(box({ graphql }).propose('delete', { commentId: 'ic:7' }), /Not a comment id/)
  await assert.rejects(box({ graphql }).propose('delete', { context: ' ' }), /needs context/)
  await assert.rejects(box({ graphql }).propose('resolve', { body: '' }), /needs body/)
})

test('approving reads the thread again: a reply, an edit or a deletion since then stops it for good, with nothing sent', async () => {
  for (const [kind, nodes, said] of [
    ['delete', [ghThread({ replies: [{ login: 'amy', mine: false }] })], /@amy replied/],
    ['resolve', [ghThread({ replies: [{ login: 'amy', mine: false }] })], /@amy replied/],
    ['delete', [ghThread({ body: 'Edited by hand.' })], /changed since/],
    ['delete', [], /already gone/],
  ] as const) {
    const b = box({ graphql: threads([ghThread()]) })
    const p = await b.propose(kind)
    b.forge.serve({ graphql: threads([...nodes]) })
    await assert.rejects(b.approve(p), (e: unknown) => e instanceof OutdatedError && said.test(e.message))
    assert.deepEqual(b.sent(), [])
  }
})

test('when resolving fails after the reply, trying again does not post the reply twice', async () => {
  const b = box(glRoutes([glNote(7, LOGIN)]))
  const p = await b.propose('resolve', { prUrl: GL_URL, commentId: 'note:7' })
  b.forge.serve({ [`PUT ${GL_MR}/discussions/d1`]: { _exit: 1, _stderr: 'HTTP 502' } })
  await assert.rejects(b.approve(p), /The reply is posted, but its thread wasn’t resolved: .*502/)
  b.forge.serve({ [`PUT ${GL_MR}/discussions/d1`]: {}, [`${GL_MR}/discussions`]: [{ id: 'd1', notes: [glNote(7, LOGIN), glNote(8, LOGIN)] }] })
  await b.approve(p)
  assert.deepEqual(b.sent().map(c => [c.method, c.path]), [
    ['POST', `${GL_MR}/discussions/d1/notes`],
    ['PUT', `${GL_MR}/discussions/d1`],
    ['PUT', `${GL_MR}/discussions/d1`],
  ])
})

async function repliedOnly() {
  const b = box(glRoutes([glNote(7, LOGIN)]))
  const p = await b.propose('resolve', { prUrl: GL_URL, commentId: 'note:7' })
  b.forge.serve({ [`PUT ${GL_MR}/discussions/d1`]: { _exit: 1, _stderr: 'HTTP 502' } })
  await assert.rejects(b.approve(p), (e: unknown) => e instanceof OnlyUserError && /The reply is posted/.test(e.message))
  b.forge.serve({ [`PUT ${GL_MR}/discussions/d1`]: {}, [`${GL_MR}/discussions`]: [{ id: 'd1', notes: [glNote(7, LOGIN), glNote(8, LOGIN, { body: 'Fixed since.\n' })] }] })
  const replies = () => b.sent().filter(c => c.method === 'POST').map(c => c.fields.body)
  return { b, p, replies }
}

test('a reply that is in the thread already is not posted again by a new proposal, which only resolves it', async () => {
  const { b, replies } = await repliedOnly()
  await b.approve(await b.propose('resolve', { prUrl: GL_URL, commentId: 'note:7' }))
  assert.deepEqual(replies(), ['Fixed since.'])
  assert.equal(b.sent().filter(c => c.method === 'PUT').length, 2)
})

test('a reply you edited after the first went out is posted, once', async () => {
  const { b, p, replies } = await repliedOnly()
  const edited = { ...p, body: 'Fixed in the last push.', edited: true }
  await b.approve(edited)
  assert.deepEqual(replies(), ['Fixed since.', 'Fixed in the last push.'])
  b.forge.serve({ [`${GL_MR}/discussions`]: [{ id: 'd1', notes: [glNote(7, LOGIN), glNote(8, LOGIN, { body: 'Fixed since.' }), glNote(9, LOGIN, { body: 'Fixed in the last push.' })] }] })
  await b.approve(edited)
  assert.equal(replies().length, 2)
})

test('GitLab: a system note is no reply, an emoji keeps the comment, and deleting removes the note', async () => {
  const moved = glNote(9, LOGIN, { system: true, body: 'changed this line in version 3' })
  const b = box(glRoutes([glNote(7, LOGIN), moved]))
  const p = await b.propose('delete', { prUrl: GL_URL, commentId: 'note:7' })
  assert.equal(p.title, 'AB-9 · Delete comment: src/sync.ts:42')
  await b.approve(p)
  assert.deepEqual(b.sent().map(c => [c.method, c.path]), [['DELETE', `${GL_MR}/notes/7`]])
  await assert.rejects(box(glRoutes([glNote(7, LOGIN)], [{ name: 'eyes' }])).propose('delete', { prUrl: GL_URL, commentId: 'note:7' }), /reacted/)
  await assert.rejects(box(glRoutes([glNote(7, 'amy')])).propose('delete', { prUrl: GL_URL, commentId: 'note:7' }), /Dominus didn’t post/)
})

test('the posted comments are listed from every page with what may be done to each, and without a call when there are none', async () => {
  const b = box({ graphql: threads([ghThread({ mine: false }), ghThread({ reactions: 2 }), ghThread({ replies: [{ login: 'amy', mine: false }] })]) })
  const found = await b.list()
  assert.deepEqual(found.map(c => [c.id, c.path, c.line, c.reactions, c.canDelete, c.canResolve]), [['rc:7', 'src/sync.ts', 42, 2, false, true], ['rc:7', 'src/sync.ts', 42, 0, false, false]])
  assert.deepEqual(found[1].replies, [{ author: 'amy', body: 'Hm.', isMine: false }])

  let page = 0
  const paged = fakeForge()
  const exec = async (args: string[]) => {
    paged.serve({ graphql: threads([ghThread()], page++ ? '' : 'next') })
    return paged.answer(args)
  }
  assert.equal((await postedComments({ exec }, URL, () => new Set([BODY]))).length, 2)
  assert.deepEqual(paged.calls.map(c => c.fields.after), [undefined, 'next'])

  const none = box({}, [])
  assert.deepEqual(await none.list(), [])
  assert.deepEqual(none.forge.calls, [])
  await assert.rejects(box({ graphql: { data: {} } }).list(), /gave no review threads/)
  await assert.rejects(none.list('https://example.com/x'), /Not a PR link/)
})
