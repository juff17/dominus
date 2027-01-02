import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Gate } from '../../settings/automations.ts'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { fakeKind, manual, pr, who, world } from './engine-fixture.test.ts'

const { engine, fileStore, realClock, DEADLINE_S, SEND_S } = await import('./engine.ts')
const { watched } = await import('./watched.ts')
const { MAX_S } = await import('./forge.ts')
const { WAIT_MS } = await import('../../core/api.ts')
const { SEND_MS } = await import('../../release/dominusd.ts')
const { FINISH_MS } = await import('../../daemon/stopping.ts')
type Stored = import('./types.ts').Stored
const { LockHeld } = await import('../../core/lock.ts')
const { OnlyUserError, OutdatedError } = await import('./types.ts')
const { readProposalFile, readProposals, settledIn } = await import('../../agents/proposals.ts')
const { entryFrom, triesOf } = await import('./tries.ts')

const noted = (p: Stored, by: string) => ({ ...entryFrom({ id: p.id, kind: p.kind, outcome: p.status, by, settledAt: (p.result as { at: number }).at, body: p.body, agentId: p.claude_session })[0] })

test('propose stores it pending with who proposed it, replacing an older one by the same agent about the same thing', async () => {
  const { w, done } = world(fakeKind())
  try {
    const e = engine(w)
    const first = await e.propose({ kind: 'reply', body: 'one' }, who)
    assert.deepEqual([first.policy, first.replaced, first.started], ['ask', null, null])
    const stored = w.store.load(first.p.id)
    assert.deepEqual([stored?.status, stored?.session, stored?.claude_session, stored?.pane, stored?.tmux, stored?.title], ['pending', 's-1', 's-1', '%3', '', 'Do reply'])
    assert.match(first.p.id, /^1000-reply-[0-9a-f]{6}$/)
    const other = await e.propose({ kind: 'reply', body: 'theirs' }, { ...who, session: 's-2' })
    const second = await e.propose({ kind: 'reply', body: 'two' }, who)
    assert.equal(second.replaced, first.p.id)
    assert.deepEqual(w.store.every().map(p => p.id).sort(), [other.p.id, second.p.id].sort())
  } finally {
    done()
  }
})

test('after a /clear an agent’s new proposal replaces the one it made before, a Jira comment too, and never another agent’s', async () => {
  const { w, done } = world(fakeKind({ build: async (req, by) => ({ kind: 'reply', title: 'x', key: req.thing === 'jira' ? `jira:${by.session}` : 'reply:1', pr }) }))
  try {
    const e = engine(w)
    const cleared = { ...who, session: 's-2', ids: ['s-1', 's-2'] }
    const check = async (thing: string) => {
      const theirs = await e.propose({ kind: 'reply', thing }, { ...who, session: 's-9' })
      const before = await e.propose({ kind: 'reply', thing }, who)
      const after = await e.propose({ kind: 'reply', thing }, cleared)
      assert.equal(after.replaced, before.p.id, thing)
      assert.ok(w.store.load(theirs.p.id), thing)
    }
    await check('line')
    await check('jira')
    assert.equal(w.store.every().length, 4)
  } finally {
    done()
  }
})

test('a proposal on a PR keeps the PR’s title, reading it only when its kind didn’t, and goes on without it', async () => {
  const { w, done } = world(fakeKind())
  try {
    const paths: string[] = []
    w.exec = async (args, opts) => {
      paths.push(args.join(' '))
      assert.equal(opts?.timeoutMs, 5000, 'a forge that hangs holds the proposal up for 5 s at most')
      return { ok: true, out: JSON.stringify({ title: 'Retry failed payouts', head: { ref: 'x' } }), err: '', exit: 0 }
    }
    const e = engine(w)
    assert.equal((await e.propose({ kind: 'reply' }, who)).p.pr.title, 'Retry failed payouts')
    assert.equal(paths.length, 1)
    w.exec = async () => ({ ok: false, out: '', err: 'no access', exit: 1 })
    assert.equal((await e.propose({ kind: 'reply' }, who)).p.pr.title, '')
    w.kind = () => fakeKind({ build: async () => ({ kind: 'reply', title: 'x', key: 'x', pr: { ...pr, title: 'Read already' } }) })
    w.exec = async () => assert.fail('read twice')
    assert.equal((await engine(w).propose({ kind: 'reply' }, who)).p.pr.title, 'Read already')
  } finally {
    done()
  }
})

test('off is refused, deploy and what the kind says must ask always ask, auto approves at once', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind, () => rulesWith({ 'github-answer-rest-reply': { act: 'leave', gate: undefined }, 'github-flaky-pr-retry': { gate: 'auto' } }))
  try {
    const e = engine(w)
    await assert.rejects(e.propose({ kind: 'reply' }, who), (err: { status: number; type: string; message: string }) => err.status === 422 && err.type === 'kind-off' && /Automations › GitHub › Reply to comments/.test(err.message))
    assert.equal((await e.propose({ kind: 'deploy' }, who)).policy, 'ask')
    assert.equal((await e.propose({ kind: 'retry', thing: 2, body: 'briefed' }, who)).policy, 'ask')
    const auto = await e.propose({ kind: 'retry', thing: 3 }, who)
    assert.equal(auto.policy, 'auto')
    const r = await auto.started
    assert.deepEqual([r?.ok, r?.status], [true, 'done'])
    const p = w.store.load(auto.p.id)
    assert.deepEqual([p?.status, (p?.result as { auto: boolean } | undefined)?.auto, p?.reported, p?.running], ['done', true, false, undefined])
    assert.equal(w.store.history().at(-1)?.auto, true)
    await assert.rejects(e.propose({ kind: 'push' }, who), /kind must be one of/)
  } finally {
    done()
  }
})

test('two kinds in one call each follow their own rule', async () => {
  const { w, done } = world(fakeKind(), () => rulesWith({ 'github-pushed-local-move': { gate: 'agent' } }))
  try {
    const e = engine(w)
    const { p, policy } = await e.propose({ kind: 'move' }, who)
    assert.deepEqual([policy, e.mayAgentApprove(p)], ['agent', true])
    assert.equal((await e.propose({ kind: 'reply' }, who)).policy, 'ask')
  } finally {
    done()
  }
})

test('approve runs it once, with an edited body, and settles it done or failed; a move is handed back', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply', body: 'draft' }, who)
    const [a, b] = await Promise.all([e.approve(p.id, { body: 'edited' }), e.approve(p.id)])
    assert.deepEqual([a.ok, a.message, b.ok, b.message], [true, 'Did reply', false, 'Already running'])
    assert.equal(kind.ran.length, 1)
    assert.deepEqual([kind.ran[0].body, kind.ran[0].edited, (kind.ran[0].running as { pid: number }).pid], ['edited', true, process.pid])
    const settled = w.store.load(p.id)
    assert.deepEqual([settled?.status, (settled?.result as { head: string } | undefined)?.head, settled?.running], ['done', 'abc', undefined])
    assert.equal((await e.approve(p.id)).message, 'Already done')

    const f = (await e.propose({ kind: 'reply', body: 'fail', thing: 2 }, who)).p
    const failed = await e.approve(f.id)
    assert.deepEqual([failed.ok, failed.message, w.store.load(f.id)?.status], [false, 'The forge said no', 'failed'])
    assert.equal((await e.approve(f.id, { body: 'fine now' })).ok, true, 'a failed one may be approved again')

    const m = (await e.propose({ kind: 'move' }, who)).p
    const handed = await e.approve(m.id)
    assert.deepEqual([handed.status, handed.message], ['handed', 'Approved: the session moves'])
    assert.equal(kind.ran.length, 3)
  } finally {
    done()
  }
})

test('each settling is told to every listener, by whoever approved it; one that throws stops none', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind, () => rulesWith({ 'github-flaky-pr-retry': { gate: 'auto' } }))
  try {
    const e = engine(w)
    const heard: string[] = []
    e.onSettled(() => {
      throw new Error('a listener broke')
    })
    const stop = e.onSettled((p, status, by) => heard.push(`${p.kind} ${status} ${by}`))
    const { p } = await e.propose({ kind: 'reply', body: 'draft' }, who)
    await e.approve(p.id)
    await (await e.propose({ kind: 'retry', thing: 3 }, who)).started
    const f = (await e.propose({ kind: 'reply', body: 'fail', thing: 2 }, who)).p
    await e.approve(f.id)
    const r = (await e.propose({ kind: 'reply', body: 'no', thing: 4 }, who)).p
    await e.reject(r.id)
    await e.approve((await e.propose({ kind: 'reply', body: 'mine', thing: 6 }, who)).p.id, { by: 'agent' })
    assert.deepEqual(heard, ['reply done user', 'retry done auto', 'reply failed user', 'reply rejected user', 'reply done agent'])
    stop()
    const q = (await e.propose({ kind: 'reply', body: 'later', thing: 5 }, who)).p
    await e.approve(q.id)
    assert.equal(heard.length, 5, 'a stopped listener hears nothing more')
  } finally {
    done()
  }
})

test('one found running was cut off by a crash: approving it fails it rather than sending twice', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply' }, who)
    w.store.save({ ...w.store.load(p.id), running: { at: 1, pid: 999_999_999 } } as Stored)
    const r = await e.approve(p.id)
    assert.deepEqual([r.ok, r.status], [false, 'failed'])
    assert.match(r.message, /cut off/)
    assert.equal(kind.ran.length, 0)
  } finally {
    done()
  }
})

test('what a crash cut off is settled as failed with who approved it; what runs, waits or is only handed back is left', async () => {
  const { w, done } = world(fakeKind())
  try {
    const e = engine(w)
    const heard: string[] = []
    e.onSettled((p, status, by) => heard.push(`${p.id} ${status} ${by}`))
    const dead = { at: 1, pid: 999_999_999, by: 'auto' }
    const save = async (thing: number, kind: string, over: Record<string, unknown>) => {
      const { p } = await e.propose({ kind, thing }, who)
      w.store.save({ ...p, ...over })
      return p.id
    }
    const cut = await save(1, 'reply', { running: dead })
    const reused = await save(2, 'reply', { status: 'scheduled', running: { at: 1, pid: process.ppid, start: '1' } })
    const live = await save(3, 'reply', { running: { at: 1, pid: process.ppid } })
    const waits = await save(4, 'reply', {})
    const handed = await save(5, 'move', { running: dead })
    e.settleCutOff()
    const statusOf = (id: string) => w.store.load(id)?.status
    assert.deepEqual([cut, reused, live, waits, handed].map(statusOf), ['failed', 'failed', 'pending', 'pending', 'pending'])
    assert.match(JSON.stringify(w.store.load(cut)?.result), /cut off part way/)
    assert.deepEqual(heard.sort(), [`${cut} failed auto`, `${reused} failed user`].sort())
  } finally {
    done()
  }
})

test('an agent that asks again after a crash cut its approval off sends nothing and is told why; you can still try again', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind)
  try {
    const { p } = await engine(w).propose({ kind: 'reply' }, who)
    w.store.save({ ...p, running: { at: 1, pid: 999_999_999, by: 'agent' } })
    const e = engine(w)
    e.settleCutOff()
    assert.equal(w.store.load(p.id)?.reported, false, 'its watcher would never tell the agent')
    const again = await e.approve(p.id, { by: 'agent' })
    assert.deepEqual([again.ok, kind.ran.length], [false, 0])
    assert.match(again.message, /cut off part way/)
    await e.tick()
    assert.equal(kind.ran.length, 0, 'a tick sent it again')
    assert.equal((await e.approve(p.id)).ok, true)
    assert.equal(kind.ran.length, 1)
  } finally {
    done()
  }
})

test('an outcome saved late never overwrites what you decided meanwhile', async () => {
  const { w, done } = world(fakeKind())
  const { save } = w.store
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply' }, who)
    save({ ...p, running: { at: 1, pid: 999_999_999, by: 'user' } })
    w.store.save = () => {
      throw new Error('ENOSPC')
    }
    e.settleCutOff()
    w.store.save = save
    assert.equal((await e.reject(p.id)).ok, true)
    await e.tick()
    assert.equal(w.store.load(p.id)?.status, 'rejected')
  } finally {
    done()
  }
})

for (const then of ['rejected', 'taken out'] as const)
  test(`a try that could not be saved is in the history later, with the text it went out with, when the approval is ${then} meanwhile`, async () => {
    const { w, done } = world(fakeKind())
    const { save } = w.store
    w.tryOf = noted
    try {
      const e = engine(w)
      const { p } = await e.propose({ kind: 'reply', body: 'As proposed' }, who)
      w.store.save = x => (x.running ? save(x) : assert.fail('ENOSPC'))
      await e.approve(p.id, { body: 'As edited' })
      w.store.save = save
      if (then === 'rejected') save({ ...p, status: 'rejected', result: { ok: true, message: 'Rejected', at: 2000 }, tries: [{ outcome: 'rejected', settledAt: 2000 }] })
      else rmSync(join(w.store.dir, `${p.id}.json`))
      await e.tick()
      const kept = w.store.load(p.id) ?? fileStore(settledIn(w.store.dir)).load(p.id)
      assert.ok(kept)
      assert.deepEqual(triesOf(kept).map(({ entry: x }) => [x.outcome, x.body]), [['done', 'As edited'], ...(then === 'rejected' ? [['rejected', 'As proposed']] : [])])
    } finally {
      done()
    }
  })

test('an outcome that can’t be saved is still told, never sent again, and saved by a later tick; a reject that can’t be saved is refused', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind)
  const { save } = w.store
  let isFull = false
  w.store.save = p => {
    if (isFull) throw new Error('ENOSPC')
    save(p)
  }
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply' }, who)
    const other = (await e.propose({ kind: 'reply', thing: 2 }, who)).p
    kind.run = async () => {
      isFull = true
      return { message: 'Did reply' }
    }
    assert.deepEqual(await e.approve(p.id), { ok: true, message: 'Did reply', id: p.id, status: 'done' })
    await assert.rejects(e.reject(other.id), /ENOSPC/)
    await e.tick()
    assert.deepEqual([w.store.load(p.id)?.status, (await e.approve(p.id)).message], ['pending', 'Already running'])
    isFull = false
    await e.tick()
    assert.deepEqual([w.store.load(p.id)?.status, w.store.load(p.id)?.running, w.store.load(other.id)?.status], ['done', undefined, 'pending'])
  } finally {
    done()
  }
})

async function elsewhere(dir: string, id: string, change: string): Promise<ChildProcess> {
  const code = `
    import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
    import { withProposalLock } from ${JSON.stringify(new URL('../../agents/proposals.ts', import.meta.url).href)}
    const [dir, id] = process.argv.slice(1)
    const path = dir + '/' + id + '.json'
    withProposalLock(dir, id, () => {
      const p = JSON.parse(readFileSync(path, 'utf8'))
      process.stdout.write('held')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
      ${change}
    })`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, dir, id], { stdio: ['ignore', 'pipe', 'inherit'] })
  await once(child.stdout, 'data')
  return child
}

test('approving waits for a watcher that is withdrawing it in another process, then sends nothing', async () => {
  const kind = fakeKind()
  const { w, dir, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply' }, who)
    const child = await elsewhere(dir, p.id, 'unlinkSync(path)')
    const exit = once(child, 'exit')
    assert.deepEqual(await e.approve(p.id), { ok: false, message: 'That approval is gone', id: p.id })
    assert.equal(kind.ran.length, 0)
    assert.equal(w.store.load(p.id), null, 'it does not come back')
    assert.deepEqual(await exit, [0, null])
  } finally {
    done()
  }
})

test('a watcher marking a failure as told in another process neither loses a retry nor brings back a dismissed one', async () => {
  const kind = fakeKind()
  const { w, dir, done } = world(kind)
  const mark = 'writeFileSync(path, JSON.stringify({ ...p, reported: true }))'
  try {
    const e = engine(w)
    const retried = (await e.propose({ kind: 'reply', body: 'fail' }, who)).p
    const dismissed = (await e.propose({ kind: 'reply', body: 'fail', thing: 2 }, who)).p
    await e.approve(retried.id)
    await e.approve(dismissed.id)

    const first = await elsewhere(dir, retried.id, mark)
    const firstExit = once(first, 'exit')
    assert.equal((await e.approve(retried.id, { body: 'fine now' })).ok, true)
    await firstExit
    assert.deepEqual([w.store.load(retried.id)?.status, w.store.load(retried.id)?.reported], ['done', false])

    const second = await elsewhere(dir, dismissed.id, mark)
    const secondExit = once(second, 'exit')
    assert.equal((await e.dismiss(dismissed.id)).ok, true)
    await secondExit
    assert.equal(w.store.load(dismissed.id), null)
  } finally {
    done()
  }
})

test('one another live process is running is neither approved again nor rejected', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply' }, who)
    w.store.save({ ...w.store.load(p.id), running: { at: 1, pid: process.ppid } } as Stored)
    assert.deepEqual([(await e.approve(p.id)).message, (await e.reject(p.id)).message], ['Already running', 'Already running'])
    assert.deepEqual([kind.ran.length, w.store.load(p.id)?.status], [0, 'pending'])
  } finally {
    done()
  }
})

test('a hand-back that throws leaves it pending and free to approve again', async () => {
  let isBroken = true
  const kind = fakeKind({
    handBack: () => {
      if (isBroken) throw new Error('no commits')
      return null
    },
  })
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply' }, who)
    assert.deepEqual(await e.approve(p.id), { ok: false, message: 'no commits', id: p.id })
    assert.deepEqual([w.store.load(p.id)?.status, w.store.load(p.id)?.running], ['pending', undefined])
    isBroken = false
    assert.equal((await e.approve(p.id)).ok, true)
  } finally {
    done()
  }
})

test('reject, dismiss and withdraw; none while an approval runs, which also refuses a replacement', async () => {
  let release = () => {}
  const kind = fakeKind({ run: () => new Promise(r => (release = () => r({ message: 'Did it' }))) })
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const one = (await e.propose({ kind: 'reply' }, who)).p
    assert.deepEqual([(await e.reject(one.id)).ok, w.store.load(one.id)?.status], [true, 'rejected'])
    assert.throws(() => e.withdraw(one.id), (err: { status: number; type: string }) => err.status === 409 && err.type === 'already-settled')

    const two = (await e.propose({ kind: 'reply', thing: 2 }, who)).p
    const going = e.approve(two.id)
    assert.equal(e.isBusy(two.id), true)
    assert.equal((await e.dismiss(two.id)).ok, false)
    assert.throws(() => e.withdraw(two.id), (err: { status: number; type: string }) => err.status === 409 && err.type === 'running')
    await assert.rejects(e.propose({ kind: 'reply', thing: 2 }, who), (err: { status: number; type: string }) => err.status === 409 && err.type === 'running')
    release()
    await going

    const three = (await e.propose({ kind: 'reply', thing: 3 }, who)).p
    assert.equal(e.withdraw(three.id).ok, true)
    assert.equal(w.store.load(three.id), null)
    assert.throws(() => e.withdraw(three.id), (err: { status: number }) => err.status === 404)
    const four = (await e.propose({ kind: 'reply', thing: 4 }, who)).p
    assert.equal((await e.dismiss(four.id)).ok, true)
  } finally {
    done()
  }
})

test('an agent may approve its own only while the kind is set to agent or automatic, never a deploy or one that must ask', async () => {
  const kind = fakeKind()
  let gate: Gate = 'agent'
  const { w, done } = world(kind, () => rulesWith({ 'github-answer-rest-reply': { gate }, 'github-flaky-pr-retry': { gate: 'agent' } }))
  try {
    const e = engine(w)
    const { p, policy } = await e.propose({ kind: 'reply' }, who)
    assert.equal(policy, 'agent')
    assert.equal(e.mayAgentApprove(p), true)
    gate = 'ask'
    assert.equal(e.mayAgentApprove(p), false, 'read at call time')
    assert.equal(e.mayAgentApprove((await e.propose({ kind: 'deploy' }, who)).p), false)
    assert.equal(e.mayAgentApprove((await e.propose({ kind: 'retry', body: 'briefed' }, who)).p), false)
    gate = 'auto'
    assert.equal(e.mayAgentApprove(p), true, 'a rule made automatic lets the ones already waiting through')
    assert.equal(e.mayAgentApprove((await e.propose({ kind: 'deploy', thing: 2 }, who)).p), false)
    gate = 'agent'
    const r = await e.approve(p.id, { by: 'agent' })
    const stored = w.store.load(p.id)
    assert.deepEqual([r.ok, stored?.approved_by, stored?.reported], [true, 'agent', true])
  } finally {
    done()
  }
})

test("the deadline: a step that sends refuses to start with under a minute and a half left", () => {
  let t = 0
  const clock = realClock(DEADLINE_S, () => t)
  const why = `A step that sends must not start with under SEND_S (${SEND_S} s) left of the DEADLINE_S (${DEADLINE_S} s) clock. Started later it could be cut off half way, or still be sending after the caller has given up.`
  assert.doesNotThrow(() => clock.inTime('the push'), why)
  t = (DEADLINE_S - SEND_S + 1) * 1000
  assert.throws(() => clock.inTime('the push'), /Ran out of time before the push; nothing was sent/, why)
})

test('the approval clock outlasts its slowest step, a push, so no push is cut off part way', () => {
  assert.ok(DEADLINE_S > MAX_S, `The ${DEADLINE_S} s approval clock must stay longer than its slowest step, a ${MAX_S} s push, or a push is cut off part way. Raise DEADLINE_S or shorten MAX_S.`)
})

test('an update waits longer than the approval clock before it kills dominusd, so it never cuts off a send', () => {
  assert.ok(FINISH_MS > DEADLINE_S * 1000, 'dominusd finishes what is being sent before it ends. Keep FINISH_MS in backend/daemon/stopping.ts above DEADLINE_S.')
  assert.ok(SEND_MS > FINISH_MS + 10_000, 'dominusd stops by itself at FINISH_MS, then closes what is open. Keep SEND_MS in backend/release/dominusd.ts over 10 s above it, or the command kills it while it closes.')
})

test('a ?wait=true call waits longer than the approval behind it, so the client never reports a failure for one that succeeded', () => {
  assert.ok(WAIT_MS > DEADLINE_S * 1000, 'A ?wait=true call must wait longer than the action behind it, or the client reports a failure for an approval that succeeded. Keep WAIT_MS above the approval clock.')
})

test('a proposal from an older version, with no kind dominusd runs, fails on approve', async () => {
  const { w, done } = world(fakeKind())
  try {
    w.store.save({ id: '5-comment-x', kind: 'comment', status: 'pending', at: 1, title: 't', key: 'k', session: 's', pr })
    const r = await engine(w).approve('5-comment-x')
    assert.deepEqual([r.ok, r.message], [false, 'Proposed by an older version; ask its agent to propose it again'])
  } finally {
    done()
  }
})

test("a Jira proposal's screenshot copies go with it, and nothing outside their folder does", async () => {
  const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
  const { dropCopies } = await import('./engine.ts')
  const images = mkdtempSync(join(tmpdir(), 'images-'))
  try {
    const batch = join(images, 'proposals', '17-ab')
    mkdirSync(join(batch, '0'), { recursive: true })
    writeFileSync(join(batch, '0', 'shot.png'), 'x')
    writeFileSync(join(images, 'keep.png'), 'x')
    const logs = join(images, 'proposals', '18-cd')
    mkdirSync(join(logs, '0'), { recursive: true })
    dropCopies({ images: [join(batch, '0', 'shot.png'), join(images, 'keep.png'), '/etc/passwd', join(images, 'proposals', '..', 'keep.png')], files: [join(logs, '0', 'run.log')] }, images)
    assert.deepEqual([existsSync(batch), existsSync(logs), existsSync(join(images, 'keep.png'))], [false, false, true])
  } finally {
    rmSync(images, { recursive: true, force: true })
  }
})

test('a run that must wait leaves it scheduled; the tick runs it once due, by whoever approved it, and a cancel rejects it', async () => {
  let due = false
  const kind = fakeKind({
    run: async p => (due ? { message: `Did ${p.kind}` } : { message: 'Runs when run 5 ends', isLater: true }),
    isDue: async () => due,
  })
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'retry' }, who)
    assert.deepEqual(await e.approve(p.id), { ok: true, message: 'Runs when run 5 ends', id: p.id, status: 'scheduled' })
    assert.equal(w.store.load(p.id)?.status, 'scheduled')
    assert.deepEqual((await e.approve(p.id)).message, 'Already scheduled')
    assert.equal(await e.tick(), 0)
    due = true
    assert.equal(await e.tick(), 1)
    const ran = w.store.load(p.id)
    assert.deepEqual([ran?.status, (ran?.result as { auto?: boolean } | undefined)?.auto], ['done', false])
    for (const by of ['auto', 'agent'] as const) {
      due = false
      const q = (await e.propose({ kind: 'retry', thing: by }, who)).p
      await e.approve(q.id, { by })
      due = true
      assert.equal(await e.tick(), 1)
      const done = w.store.load(q.id)
      assert.deepEqual([done?.status, (done?.result as { auto?: boolean } | undefined)?.auto, done?.approved_by], ['done', by === 'auto', by === 'agent' ? 'agent' : undefined])
    }
    due = false
    const other = await e.propose({ kind: 'retry', thing: 2 }, who)
    await e.approve(other.p.id)
    assert.deepEqual(await e.reject(other.p.id), { ok: true, message: 'Canceled before it ran', id: other.p.id, status: 'rejected' })
  } finally {
    done()
  }
})

test('an agent told its retry is scheduled still hears how it went once the tick runs it', async () => {
  let isDue = false
  const kind = fakeKind({
    run: async p => {
      if (!isDue) return { message: 'Runs when run 5 ends', isLater: true }
      if (p.key === 'retry:broken') throw new Error('HTTP 502')
      return { message: 'Did it' }
    },
    isDue: async () => isDue,
  })
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const [fine, broken] = await Promise.all(['fine', 'broken'].map(async thing => (await e.propose({ kind: 'retry', thing }, who)).p.id))
    const reported = () => [fine, broken].map(id => [w.store.load(id)?.status, w.store.load(id)?.reported])
    await Promise.all([fine, broken].map(id => e.approve(id, { by: 'agent' })))
    assert.deepEqual(reported(), [['scheduled', true], ['scheduled', true]], 'the approve call told it')
    isDue = true
    await e.tick()
    await e.tick()
    assert.deepEqual(reported(), [['done', false], ['failed', false]])
  } finally {
    done()
  }
})

test('one schedule that cannot be checked does not hold up the others', async () => {
  let isDue = false
  const kind = fakeKind({
    run: async p => (isDue ? { message: `Did ${p.kind}` } : { message: 'Waits', isLater: true }),
    isDue: async p => {
      if (p.kind === 'reply') throw new Error('HTTP 502')
      return isDue
    },
  })
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const ids: string[] = []
    for (const name of ['reply', 'retry']) {
      const { p } = await e.propose({ kind: name }, who)
      await e.approve(p.id)
      ids.push(p.id)
    }
    isDue = true
    assert.equal(await e.tick(), 1)
    assert.deepEqual(ids.map(id => w.store.load(id)?.status), ['scheduled', 'done'])
  } finally {
    done()
  }
})

test('an outcome is saved even while another process holds the approval, or it could run twice', async () => {
  const { w, done } = world(fakeKind())
  try {
    let isHeld = false
    const store = { ...w.store, locked: <T>(id: string, fn: () => T): T => {
      if (isHeld) throw new LockHeld(id)
      return w.store.locked(id, fn)
    } }
    const e = engine({ ...w, store, kind: name => {
      const k = w.kind(name)
      return k && { ...k, run: async (p, cx) => ((isHeld = true), k.run(p, cx)) }
    } })
    const { p } = await e.propose({ kind: 'reply' }, who)
    assert.equal((await e.approve(p.id)).ok, true)
    assert.equal(w.store.load(p.id)?.status, 'done')
  } finally {
    done()
  }
})

test('a broken line in the history is skipped, and the rest is read', () => {
  const { w, dir, done } = world(fakeKind())
  try {
    writeFileSync(join(dir, 'log.jsonl'), '{"kind":"push"}\n{"kind":\n[1]\n{"kind":"retry"}\n')
    assert.deepEqual(w.store.history().map(h => h.kind), ['push', 'retry'])
  } finally {
    done()
  }
})

test('a scheduled run whose PR moved on leaves the waiting list with its reason kept; any other failure stays to try again', async () => {
  const errors: Error[] = [new OutdatedError('unit is from an older head'), new Error('HTTP 502')]
  let due = false
  const kind = fakeKind({
    run: async () => {
      if (!due) return { message: 'Runs when run 5 ends', isLater: true }
      throw errors.shift()
    },
    isDue: async () => due,
  })
  const { w, dir, done } = world(kind)
  try {
    const e = engine(w)
    const old = (await e.propose({ kind: 'retry' }, who)).p
    await e.approve(old.id)
    due = true
    const told: string[] = []
    e.onSettled((p, status) => told.push(`${p.id} ${status}`))
    assert.equal(await e.tick(), 1)
    assert.deepEqual(readProposals(dir), [])
    const kept = readProposalFile(old.id, dir)
    assert.deepEqual([kept?.status, kept?.result?.message, told], ['failed', 'unit is from an older head', [`${old.id} failed`]])
    const flaky = (await e.propose({ kind: 'retry', thing: 2 }, who)).p
    assert.equal((await e.approve(flaky.id)).ok, false)
    assert.deepEqual(readProposals(dir).map(p => [p.id, p.status]), [[flaky.id, 'failed']])
    assert.equal(e.withdraw(old.id).ok, true)
  } finally {
    done()
  }
})

test('with Run manual jobs off no agent proposes a manual job or a deployment, and only you approve one that waits', async () => {
  const kind = fakeKind({ kinds: ['manual', 'deploy', 'retry'], mustAsk: () => false })
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'deploy' }, who)
    manual.isOn = false
    for (const k of ['manual', 'deploy']) await assert.rejects(e.propose({ kind: k, thing: 2 }, who), (err: { type: string; message: string }) => err.type === 'kind-off' && /Run manual jobs is off/.test(err.message))
    assert.equal(e.mayAgentApprove(p), false)
    for (const by of ['auto', 'agent'] as const) assert.deepEqual([(await e.approve(p.id, { by })).ok, w.store.load(p.id)?.status], [false, 'pending'])
    assert.equal(kind.ran.length, 0)
    assert.equal((await e.approve(p.id, { by: 'user' })).ok, true)
    assert.equal((await e.propose({ kind: 'retry' }, who)).policy, 'ask', 'a retry is not a manual job')
  } finally {
    manual.isOn = true
    done()
  }
})

test('what you ask for yourself runs at once, whatever the rules say', async () => {
  const { w, done } = world(fakeKind(), () => rulesWith({ 'github-flaky-pr-retry': { isOn: false } }))
  try {
    const e = engine(w)
    await assert.rejects(e.propose({ kind: 'retry' }, who))
    const mine = await e.propose({ kind: 'retry', body: 'briefed' }, { session: '', pane: '', tmux: '' }, true)
    assert.deepEqual([(await mine.started)?.status, w.store.history().at(-1)?.auto], ['done', false])
  } finally {
    done()
  }
})

test('a post that got no answer is sent again only by you, also after a try that failed for sure and when its agent proposes it anew', async () => {
  let isAnswered = false
  let isDown = false
  const sent: string[] = []
  const kind = fakeKind({
    build: async req => ({ kind: String(req.kind), title: 'Comment', key: 'general:0123456789ab', pr, body: String(req.body) }),
    kinds: ['reply'],
    mustAsk: () => false,
    run: async p => {
      sent.push(String(p.body))
      if (isDown) throw new Error('no such host')
      if (!isAnswered) throw new OnlyUserError('No answer came back')
      return { message: 'Posted' }
    },
  })
  const { w, done } = world(kind, () => rulesWith({ 'github-answer-rest-reply': { gate: 'auto' } }))
  try {
    const e = engine(w)
    const first = await e.propose({ kind: 'reply', body: 'one' }, who)
    assert.equal((await first.started)?.status, 'failed')
    assert.equal(e.mayAgentApprove(w.store.load(first.p.id) as Stored), false)
    assert.deepEqual([(await e.approve(first.p.id, { by: 'agent' })).message, sent], ['No answer came back', ['one']])
    isDown = true
    assert.equal((await e.approve(first.p.id)).ok, false)
    assert.equal((await e.approve(first.p.id, { by: 'agent' })).ok, false)
    assert.deepEqual(sent, ['one', 'one'])
    isDown = false
    assert.equal(e.withdraw(first.p.id).ok, true)
    const again = await e.propose({ kind: 'reply', body: 'one' }, who)
    assert.deepEqual([again.policy, again.started, sent], ['ask', null, ['one', 'one']])
    assert.match(String(again.p.briefing), /may be posted already/)
    isAnswered = true
    assert.equal((await e.approve(again.p.id)).ok, true)
    assert.equal((await e.propose({ kind: 'reply', body: 'next' }, who)).policy, 'auto', 'one that went through lifts it')
    await e.settled()
  } finally {
    done()
  }
})

test('each try keeps the text it went out with, in the one record of its approval', async () => {
  const { w, done } = world(fakeKind())
  let now = 1000
  w.now = () => ++now
  w.tryOf = noted
  try {
    const e = engine(w)
    const { id } = (await e.propose({ kind: 'reply', body: 'fail' }, who)).p
    await e.approve(id)
    assert.match(JSON.stringify(w.store.load(id)?.tries), /"body":"fail"/, 'a version that edits the text would change what was sent')
    await e.approve(id, { body: 'Better now' })
    const p = w.store.load(id)
    assert.ok(p)
    assert.deepEqual(triesOf(p).map(({ entry: x }) => [x.outcome, x.by, x.body]), [['failed', 'user', 'fail'], ['done', 'user', 'Better now']])
    assert.equal(JSON.stringify(p).split('Better now').length, 2, 'the text is stored twice')
  } finally {
    done()
  }
})

test('one that failed is kept when it is dismissed, withdrawn or proposed anew; one that never settled is not', async () => {
  const { w, done } = world(fakeKind())
  w.tryOf = noted
  const kept = () => fileStore(settledIn(w.store.dir)).every().map(p => p.id).sort()
  try {
    const e = engine(w)
    const failed = async (thing: number) => {
      const { id } = (await e.propose({ kind: 'reply', body: 'fail', thing }, who)).p
      await e.approve(id)
      return id
    }
    const [dismissed, withdrawn, replaced] = [await failed(1), await failed(2), await failed(3)]
    await e.dismiss(dismissed)
    e.withdraw(withdrawn)
    const { p: waiting } = await e.propose({ kind: 'reply', thing: 3 }, who)
    assert.deepEqual(kept(), [dismissed, withdrawn, replaced].sort())
    await e.dismiss(waiting.id)
    assert.deepEqual([w.store.every(), kept().length], [[], 3])
  } finally {
    done()
  }
})

test('an old try moved into a record while its approval runs stays in it', async () => {
  const old = { outcome: 'failed', settledAt: 5, body: 'Long ago' }
  const { w, done } = world(fakeKind({ run: async p => {
    const now = w.store.load(p.id)
    assert.ok(now)
    w.store.save({ ...now, tries: [old] })
    return { message: 'Did it' }
  } }))
  w.tryOf = noted
  try {
    const e = engine(w)
    const { id } = (await e.propose({ kind: 'reply', body: 'Now' }, who)).p
    await e.approve(id)
    const p = w.store.load(id)
    assert.ok(p)
    assert.deepEqual(triesOf(p).map(({ entry: x }) => x.body), ['Long ago', 'Now'])
  } finally {
    done()
  }
})

test('an outcome whose try can’t be noted is settled all the same', async () => {
  const { w, done } = world(fakeKind())
  w.tryOf = () => {
    throw new Error('no summary')
  }
  try {
    const e = engine(w)
    const { id } = (await e.propose({ kind: 'reply' }, who)).p
    assert.equal((await e.approve(id)).ok, true)
    assert.equal(w.store.load(id)?.status, 'done')
  } finally {
    done()
  }
})

test('a settled proposal is put away after a week, and one that failed or waits is not', async () => {
  const { w, done } = world(fakeKind())
  let now = 1000
  w.now = () => now
  try {
    const e = engine(w)
    const [posted, failed, waiting] = await Promise.all([{ thing: 1 }, { thing: 2, body: 'fail' }, { thing: 3 }].map(async o => (await e.propose({ kind: 'reply', ...o }, who)).p.id))
    await e.approve(posted)
    await e.approve(failed)
    const left = () => w.store.every().map(p => p.id).sort()
    now += 6 * 24 * 3600_000
    await e.tick()
    assert.deepEqual(left(), [posted, failed, waiting].sort())
    now += 2 * 24 * 3600_000
    await e.tick()
    assert.deepEqual(left(), [failed, waiting].sort())
    const asked: unknown[] = []
    const { every } = w.store
    w.store.every = only => {
      asked.push(only)
      return every(only)
    }
    now += 30_000
    await e.tick()
    assert.deepEqual(asked, ['open', 'open'], 'settled approvals were read again within the hour')
  } finally {
    done()
  }
})

test('what is refused says it did not go through, and sends nothing', async () => {
  const kind = fakeKind()
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'reply' }, who)
    const no = (message: string, id = p.id) => ({ ok: false, message, id })
    const both = (id: string) => Promise.all([e.approve(id), e.reject(id)])
    assert.deepEqual(await Promise.all([both('gone'), e.dismiss('gone')]), [[no('That approval is gone', 'gone'), no('That approval is gone', 'gone')], no('That approval is gone', 'gone')])
    assert.deepEqual(await e.approve(p.id, { skipImages: true }), no('Only a new PR or a push can leave its screenshots out'))
    const pasted = await e.approve((await e.propose({ kind: 'retry' }, who)).p.id, { images: ['/none.png'] })
    assert.deepEqual([pasted.ok, pasted.message], [false, 'Only a PR comment or reply takes pasted pictures'])
    w.store.save({ ...p, running: { at: 1, pid: process.pid } })
    assert.deepEqual(await both(p.id), [no('Already running'), no('Already running')])
    assert.deepEqual(await e.dismiss(p.id), no('It’s being approved right now'))
    const settled = ['done', 'rejected', 'handed'].map(status => ({ ...p, id: `${p.id}-${status}`, status }))
    settled.forEach(w.store.save)
    assert.deepEqual(await Promise.all(settled.map(s => both(s.id))), settled.map(s => [no(`Already ${s.status}`, s.id), no(`Already ${s.status}`, s.id)]))
    w.store.save({ ...p, status: 'failed' })
    assert.deepEqual(await e.reject(p.id), no('Already failed'))
    assert.equal(kind.ran.length, 0)
  } finally {
    done()
  }
})

test('a new proposal replaces the hand-back its agent has heard of, and leaves one it hasn’t or another agent’s', async () => {
  const { w, done } = world(fakeKind())
  try {
    const e = engine(w)
    const handed = async (by: typeof who, isHeard: boolean) => {
      const { p } = await e.propose({ kind: 'move' }, by)
      await e.approve(p.id)
      if (isHeard) watched(w.store).heard(p.id)
      return p.id
    }
    const theirs = await handed({ ...who, session: 's-9' }, true)
    const untold = await handed(who, false)
    const next = await e.propose({ kind: 'move' }, who)
    assert.deepEqual([next.replaced, w.store.load(untold)?.status], [null, 'handed'], 'what you left out is still to be told')
    watched(w.store).heard(untold)
    const last = await e.propose({ kind: 'move' }, { ...who, session: 's-2', ids: ['s-1', 's-2'] })
    assert.ok(last.replaced)
    assert.deepEqual(w.store.every().map(p => p.id).sort(), [theirs, last.p.id].sort())
  } finally {
    done()
  }
})

test('dominusd hears when the first send starts and when the last one ends', async () => {
  const releases: (() => void)[] = []
  const kind = fakeKind({ run: () => new Promise(r => releases.push(() => r({ message: 'Did it' }))) })
  const { w, done } = world(kind)
  try {
    const e = engine(w)
    const heard: boolean[] = []
    e.onSending(() => heard.push(e.isSending()))
    const ids = [(await e.propose({ kind: 'reply' }, who)).p.id, (await e.propose({ kind: 'reply', thing: 2 }, who)).p.id]
    assert.equal(e.isSending(), false)
    const sends = ids.map(id => e.approve(id))
    assert.deepEqual([heard, e.isSending()], [[true], true])
    releases[0]?.()
    await sends[0]
    assert.deepEqual(heard, [true])
    releases[1]?.()
    await sends[1]
    await e.settled()
    assert.deepEqual([heard, e.isSending(), e.hasUnsaved()], [[true, false], false, false])
  } finally {
    done()
  }
})

test('an agent approves no manual job while those are off', async () => {
  const kind = fakeKind({ kinds: ['manual', 'retry'] })
  const { w, done } = world(kind, () => rulesWith({ 'github-flaky-pr-retry': { gate: 'agent' }, 'gitlab-manual-pr-run': { gate: 'agent' } }))
  try {
    const e = engine(w)
    const { p } = await e.propose({ kind: 'retry' }, who)
    const run = { ...p, kind: 'manual', pr: { ...p.pr, forge: 'gitlab' } }
    assert.equal(e.mayAgentApprove(run), true)
    manual.isOn = false
    assert.equal(e.mayAgentApprove(run), false)
    assert.equal(e.mayAgentApprove(p), true, 'a retry is no manual job')
    assert.equal(e.mayAgentApprove({ ...p, kind: 'unknown' }), false)
  } finally {
    manual.isOn = true
    done()
  }
})

test('a proposal that can’t be saved in place of an older one leaves the older one waiting', async () => {
  const { w, done } = world(fakeKind())
  try {
    const first = await engine(w).propose({ kind: 'reply', body: 'one' }, who)
    const broken = engine({ ...w, store: { ...w.store, save: () => { throw new Error('the disk is full') } } })
    await assert.rejects(broken.propose({ kind: 'reply', body: 'two' }, who), /the disk is full/)
    assert.deepEqual(w.store.every().map(p => p.id), [first.p.id])
  } finally {
    done()
  }
})

test('a post with no answer, saved just before dominusd dies, is not posted again by itself', async () => {
  const auto = () => rulesWith().map(r => (r.gate ? { ...r, gate: 'auto' as Gate } : r))
  const { w, done } = world(fakeKind({ run: async () => { throw new OnlyUserError('No answer came back') } }), auto)
  try {
    let isDead = false
    const dying = engine({
      ...w,
      store: {
        ...w.store,
        save: p => {
          w.store.save(p)
          isDead ||= p.status === 'failed'
          if (isDead) throw new Error('dominusd died')
        },
        logSettled: p => {
          if (isDead) throw new Error('dominusd died')
          w.store.logSettled(p)
        },
      },
    })
    await (await dying.propose({ kind: 'reply', body: 'one' }, who)).started
    const again = await engine(w).propose({ kind: 'reply', body: 'one' }, who)
    assert.deepEqual([again.policy, again.started], ['ask', null])
  } finally {
    done()
  }
})

test('a new proposal that can’t remove the older one is not kept beside it', async () => {
  const { w, done } = world(fakeKind())
  try {
    const first = await engine(w).propose({ kind: 'reply', body: 'one' }, who)
    const takeOut = (id: string): boolean => {
      if (id === first.p.id) throw new Error('the disk is full')
      return w.store.takeOut(id)
    }
    await assert.rejects(engine({ ...w, store: { ...w.store, takeOut } }).propose({ kind: 'reply', body: 'two' }, who), /the disk is full/)
    assert.deepEqual(w.store.every().map(p => p.id), [first.p.id])
  } finally {
    done()
  }
})

test('a post with no answer that is saved late is in the history too', async () => {
  const { w, done } = world(fakeKind({ run: async () => { throw new OnlyUserError('No answer came back') } }))
  try {
    let isFull = false
    const e = engine({
      ...w,
      store: {
        ...w.store,
        save: p => {
          if (isFull && p.status === 'failed') throw new Error('the disk is full')
          w.store.save(p)
        },
        logSettled: p => {
          if (isFull) throw new Error('the disk is full')
          w.store.logSettled(p)
        },
      },
    })
    const { p } = await e.propose({ kind: 'reply', body: 'one' }, who)
    isFull = true
    await e.approve(p.id)
    isFull = false
    e.saveUnsaved()
    assert.deepEqual(w.store.history().map(h => h.isUnsure), [true])
  } finally {
    done()
  }
})
