import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { aRule, rulesWith } from '../../../settings/rule-fixtures.test.ts'

import { Usage } from '../../../agents/watching/args.ts'
import { lockSync } from '../../../core/lock.ts'
import { withFileLock } from '../../../core/state-file.ts'
import { babysits, watched } from '../../approvals/watched.ts'
import { loadNotes, notesPath, prBase, setNotes } from './babysit.ts'
import { type Desk, TOLD, Unreachable, tellOutcomes } from './desk.ts'
import { type Box, GH_SHA, GH_URL, GL_PROJ, GL_SHA, GL_URL, box, capture, fixture } from './fixtures/box.ts'
import { localDesk } from './fixtures/desk.ts'
import { ApiError, AuthError, loginHint } from '../../../core/forge.ts'
import type { Job } from './forge.ts'
import type { HostResult, Pr } from '../../../clients/forge/prs.ts'
import { recordHandoff } from '../handoff.ts'
import { type PrForge, type Snap, LOG, PrGitHub, PrGitLab } from './pr-forge.ts'
import { type PrDeps, type PrState, UPGRADED, loadPrState, main, report, savePrState } from './pr.ts'
import { isWatcher, takeLock } from './pr-lock.ts'
import { findRemote } from './pr-remote.ts'
import { ShapeError } from '../../../agents/watching/reply.ts'
import { emitter } from '../../../agents/watching/shared.ts'
import { CLONE_URL, GROUP_PROJECT, PROJECT, pullUrl } from '../../../../tests/fixtures/names.ts'

const URL = pullUrl(91)
const down = (): ApiError => new ApiError('down', 'failed', ['gh', 'api'], 1)
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

type ChkOpts = { allow_failure?: boolean; waited?: number; started?: string | null; finished?: string | null; url?: string; run?: string }
const chk = (id: number, stage: string, job: string, status: string, o: ChkOpts = {}): Job => ({
  id,
  name: `${job} (stage ${stage})`,
  group: stage,
  job,
  status,
  url: o.url ?? `https://ci/${id}`,
  waited: o.waited ?? 0,
  started: o.started ?? null,
  finished: o.finished ?? null,
  allow_failure: o.allow_failure ?? false,
  ...(o.run ? { run: o.run } : {}),
})
const snap = (o: Partial<Snap> = {}): Snap => ({ state: 'open', url: URL, title: 'Add pagination', branch: 'feat', base: 'main', sha: A, fork: false, checks: [], comments: [], reviews: [], ...o })
const comment = (id: string, o: { author?: string; where?: string; body?: unknown; resolved?: boolean; thread?: string | null } = {}) => ({
  id,
  author: o.author ?? 'alice',
  where: o.where ?? '',
  body: o.body === undefined ? 'nit' : o.body,
  url: `https://x/${id}`,
  resolved: o.resolved ?? false,
  thread: o.thread ?? null,
})
const fresh = (): PrState => ({ comments: new Set(), events: new Set() })

let b: Box
let restore: () => void
beforeEach(() => {
  b = box('pr')
  restore = b.apply()
  TOLD.clear()
})
afterEach(() => {
  restore()
  b.cleanup()
})

function poll(s: Snap, state: PrState, stuck = 30, me = 'me'): string[] {
  const c = capture()
  report(s, state, me, stuck, emitter(LOG, c.write), () => {})
  return c.lines
}

describe('report', () => {
  test('a pipeline stage by stage', () => {
    const st = fresh()
    assert.deepEqual(poll(snap({ checks: [chk(1, 'build', 'compile', 'running'), chk(2, 'test', 'unit', 'waiting')] }), st), [])
    const build = chk(1, 'build', 'compile', 'success', { started: '2026-11-09T10:00:00Z', finished: '2026-11-09T10:04:00Z' })
    assert.deepEqual(poll(snap({ checks: [build, chk(2, 'test', 'unit', 'running', { started: '2026-11-09T10:04:00Z' })] }), st), ['[stage] build passed for aaaaaaaa | build ✓ (compile) · test ⏳'])
    const done = snap({ checks: [build, chk(2, 'test', 'unit', 'success', { started: '2026-11-09T10:04:00Z', finished: '2026-11-09T10:12:00Z' })] })
    assert.deepEqual(poll(done, st), ['[pipeline] passed for aaaaaaaa in 12m, 0 of 2 checks failed | build ✓ · test ✓'])
    assert.deepEqual(poll(done, st), [])
  })

  test('a head whose workflow runs are still going has not finished, and later checks are told again', () => {
    const st = fresh()
    const cla = chk(1, 'license/cla', 'cla', 'success')
    assert.deepEqual(poll(snap({ checks: [cla], runs_open: true }), st).filter(x => x.startsWith('[pipeline]')), [])
    assert.equal(poll(snap({ checks: [cla] }), st).at(-1), '[pipeline] passed for aaaaaaaa, 0 of 1 checks failed | license/cla ✓')
    assert.equal(poll(snap({ checks: [cla, chk(2, 'test', 'unit', 'success')] }), st).at(-1), '[pipeline] passed for aaaaaaaa, 0 of 2 checks failed | license/cla ✓ · test ✓')
  })

  test('a failed pipeline lists what failed and allowed failures apart', () => {
    const st = fresh()
    const checks = [chk(1, 'build', 'compile', 'success'), chk(2, 'test', 'lint', 'failed', { allow_failure: true }), chk(3, 'test', 'unit', 'failed')]
    assert.deepEqual(poll(snap({ checks }), st), [
      '[failed] lint (stage test) (allowed to fail) id=2 https://ci/2 | build ✓ · test ✗',
      '[failed] unit (stage test) id=3 https://ci/3 | build ✓ · test ✗',
      '[pipeline] failed for aaaaaaaa, 1 of 2 checks failed: unit (stage test) | build ✓ · test ✗',
    ])
    assert.deepEqual(poll(snap({ checks }), st), [])
  })

  test('a stage of only allowed failures counts them, and canceled reads as canceled', () => {
    const lines = poll(snap({ checks: [chk(1, 'build', 'compile', 'success'), chk(2, 'lint', 'lint', 'failed', { allow_failure: true })] }), fresh())
    assert.deepEqual(lines, ['[failed] lint (stage lint) (allowed to fail) id=2 https://ci/2 | build ✓ · lint ✗', '[pipeline] passed for aaaaaaaa, 0 of 1 checks failed | build ✓ · lint ✗'])
    assert.deepEqual(poll(snap({ checks: [chk(1, 'build', 'compile', 'success'), chk(2, 'test', 'unit', 'canceled')] }), fresh()), [
      '[pipeline] canceled for aaaaaaaa, 1 of 2 checks canceled: unit (stage test) | build ✓ · test ⊘',
    ])
  })

  test('a status run again on the same head is told again, ending as before', () => {
    const st = fresh()
    const jenkins = (run: string) => ({ ...chk(1, 'ci/jenkins', 'ci/jenkins', 'failed'), run })
    assert.ok(poll(snap({ checks: [jenkins('11')] }), st).some(x => x.startsWith('[failed]')))
    assert.deepEqual(poll(snap({ checks: [jenkins('11')] }), st), [])
    const again = poll(snap({ checks: [jenkins('12')] }), st)
    assert.ok(again.some(x => x.startsWith('[failed]')) && again.some(x => x.startsWith('[pipeline]')), String(again))
  })

  test('durations', () => {
    const one = (start: string, end: string | null) => poll(snap({ checks: [chk(1, 'b', 'c', 'success', { started: start, finished: end })] }), fresh())[0]
    assert.match(one('2026-11-09T10:00:00Z', '2026-11-09T11:05:59Z'), /passed for aaaaaaaa in 1h 5m,/)
    assert.match(one('2026-11-09T10:00:00Z', '2026-11-09T10:00:20Z'), /passed for aaaaaaaa in 1m,/)
    assert.match(one('2026-11-09T10:00:00Z', null), /passed for aaaaaaaa, 0 of/)
  })

  test('stage order is by first job id, and a check with no group has no progress', () => {
    const checks = [chk(9, 'deploy', 'd', 'waiting'), chk(3, 'test', 't', 'running'), chk(5, 'qa', 'q', 'manual'), chk(1, 'build', 'b', 'canceled')]
    assert.deepEqual(poll(snap({ checks }), fresh()), ['[manual] q (stage qa) id=5 https://ci/5 | build ⊘ · test ⏳ · qa ⏸ · deploy'])
    const run: Job = { id: 'run:9', name: 'workflow Fork CI (action required)', status: 'manual', url: 'https://github.com/jd/gizmo/actions/runs/9', waited: 0, allow_failure: false }
    assert.deepEqual(poll(snap({ checks: [run] }), fresh()), ['[manual] workflow Fork CI (action required) id=run:9 https://github.com/jd/gizmo/actions/runs/9'])
    assert.equal(poll(snap({ checks: [chk(3, 'test', 'unit', 'failed', { url: '' })] }), fresh())[0], '[failed] unit (stage test) id=3  | test ✗')
  })

  test('a pending job past stuck-after is told once; the threshold is inclusive', () => {
    const st = fresh()
    const s = snap({ checks: [chk(4, 'test', 'e2e', 'pending', { waited: 31.9 })] })
    assert.deepEqual(poll(s, st), ['[stuck] e2e (stage test) has waited 31 min for a runner id=4 https://ci/4 | test ⏳'])
    assert.deepEqual(poll(s, st), [])
    assert.equal(poll(snap({ checks: [chk(4, 'test', 'e2e', 'pending', { waited: 30 })] }), fresh()).length, 1)
    assert.deepEqual(poll(snap({ checks: [chk(4, 'test', 'e2e', 'pending', { waited: 29.99 })] }), fresh()), [])
  })

  test('a new head is a push, and conflict comes before behind', () => {
    const st = fresh()
    poll(snap({ sha: A, checks: [chk(3, 'test', 'unit', 'failed')] }), st)
    assert.deepEqual(poll(snap({ sha: B, checks: [chk(3, 'test', 'unit', 'failed')], conflict: true, behind: 1, needs_rebase: false }), st), [
      '[push] head moved to bbbbbbbb',
      '[conflict] feat has merge conflicts with main',
      '[behind] feat is 1 commit(s) behind main',
      '[failed] unit (stage test) id=3 https://ci/3 | test ✗',
      '[pipeline] failed for bbbbbbbb, 1 of 1 checks failed: unit (stage test) | test ✗',
    ])
  })

  test('a conflict is told again on a new head, though no clean state was seen between', () => {
    const st = fresh()
    assert.deepEqual(poll(snap({ sha: A, conflict: true }), st), ['[conflict] feat has merge conflicts with main'])
    assert.deepEqual(poll(snap({ sha: A, conflict: true }), st), [])
    assert.deepEqual(poll(snap({ sha: B, conflict: null }), st), ['[push] head moved to bbbbbbbb'])
    assert.deepEqual(poll(snap({ sha: B, conflict: true }), st), ['[conflict] feat has merge conflicts with main'])
    assert.deepEqual(poll(snap({ sha: B, conflict: true }), st), [])
  })

  test('behind is told when it starts, each time it falls further behind, and when the host starts requiring a rebase', () => {
    const st = fresh()
    const seq: [number, boolean | null, string[]][] = [
      [0, false, []],
      [2, false, ['[behind] feat is 2 commit(s) behind main']],
      [3, false, ['[behind] feat is 3 commit(s) behind main']],
      [3, false, []],
      [3, true, ['[behind] feat is 3 commit(s) behind main, and the host requires a rebase before merge']],
      [3, null, []],
      [3, true, []],
      [2, true, []],
      [0, false, []],
      [1, false, ['[behind] feat is 1 commit(s) behind main']],
      [0, true, ['[behind] feat is 0 commit(s) behind main, and the host requires a rebase before merge']],
    ]
    for (const [behind, rebase, want] of seq) assert.deepEqual(poll(snap({ behind, needs_rebase: rebase, conflict: false }), st), want, `${behind} ${rebase}`)
  })

  test('a push that lands while the base moved on is told behind again, so the babysitter rebases once more', () => {
    const st = fresh()
    assert.deepEqual(poll(snap({ sha: A, behind: 3, needs_rebase: false, conflict: false }), st), ['[behind] feat is 3 commit(s) behind main'])
    assert.deepEqual(poll(snap({ sha: B, behind: 1, needs_rebase: false, conflict: false }), st), ['[push] head moved to bbbbbbbb', '[behind] feat is 1 commit(s) behind main'])
    assert.deepEqual(poll(snap({ sha: B, behind: 1, needs_rebase: false, conflict: false }), st), [])
  })

  test('a state saved before the count and head were kept tells nothing new until it falls further behind', () => {
    const st = fresh()
    poll(snap({ sha: A }), st)
    st.lagging = [true, false]
    assert.deepEqual(poll(snap({ sha: A, behind: 2, needs_rebase: false, conflict: false }), st), [])
    assert.deepEqual(poll(snap({ sha: A, behind: 3, needs_rebase: false, conflict: false }), st), ['[behind] feat is 3 commit(s) behind main'])
  })

  test('the comment line, a long body, no body', () => {
    const st = fresh()
    assert.deepEqual(poll(snap({ comments: [comment('rc:1', { where: 'src/a.py:3', body: 'Fix  this\n\nplease' })] }), st), ['[comment] @alice on src/a.py:3: "Fix this please" id=rc:1 https://x/rc:1'])
    assert.ok(poll(snap({ comments: [comment('ic:2', { body: 'x'.repeat(300) })] }), st)[0].includes(`"${'x'.repeat(239)}…"`))
    assert.deepEqual(poll(snap({ comments: [comment('ic:3', { body: null })] }), st), ['[comment] @alice: "" id=ic:3 https://x/ic:3'])
  })

  test('own, resolved and seen comments, and a reply to a resolved thread', () => {
    const st = fresh()
    assert.deepEqual(poll(snap({ comments: [comment('rc:1', { author: 'me' }), comment('rc:2', { resolved: true })] }), st), [])
    assert.deepEqual([...st.comments], ['rc:1'])
    assert.equal(poll(snap({ comments: [comment('rc:2')] }), st).length, 1)
    const t = fresh()
    const first = comment('rc:1', { resolved: true, thread: 't1' })
    assert.deepEqual(poll(snap({ comments: [first] }), t), [])
    const reply = comment('rc:3', { body: 'one more thing', resolved: true, thread: 't1' })
    assert.deepEqual(poll(snap({ comments: [first, reply] }), t), ['[comment] @alice: "one more thing" id=rc:3 https://x/rc:3'])
    assert.deepEqual(poll(snap({ comments: [first, reply, comment('rc:4', { resolved: true, thread: 't2' })] }), t), [])
  })

  test('reviews are told once by id and never the user’s own', () => {
    const st = fresh()
    const r = [
      { id: 'rv:1', author: 'bob', state: 'approved', url: 'https://x/rv1' },
      { id: 'rv:2', author: 'carol', state: 'changes requested', url: 'https://x/rv2' },
      { id: 'approval:me', author: 'me', state: 'approved', url: 'https://x/mr' },
    ]
    assert.deepEqual(poll(snap({ reviews: r }), st), ['[review] @bob approved https://x/rv1', '[review] @carol changes requested https://x/rv2'])
    assert.deepEqual(poll(snap({ reviews: r }), st), [])
  })

  test('a GitLab approval a push took back is told again when it returns', () => {
    const st = fresh()
    const bob = [{ id: 'approval:bob', author: 'bob', state: 'approved', url: 'https://x/mr' }]
    assert.equal(poll(snap({ reviews: bob }), st).length, 1)
    assert.deepEqual(poll(snap({ reviews: [] }), st), [])
    assert.deepEqual(poll(snap({ reviews: bob }), st), ['[review] @bob approved https://x/mr'])
    assert.deepEqual(poll(snap({ reviews: bob }), st), [])
  })

  test('the saved state keeps every told event, and a reload repeats nothing', () => {
    const st = fresh()
    const s = snap({
      checks: [chk(3, 'test', 'unit', 'failed'), chk(4, 'test', 'e2e', 'pending', { waited: 40 })],
      comments: [comment('rc:1')],
      reviews: [{ id: 'rv:1', author: 'bob', state: 'approved', url: 'u' }],
      behind: 2,
      needs_rebase: false,
      conflict: true,
    })
    assert.equal(poll(s, st).length, 6)
    const path = join(b.cache, 'state.json')
    savePrState(path, st)
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
      comments: ['rc:1'],
      events: [`${A}:3:failed`, `${A}:4:stuck`, 'review:rv:1'],
      sha: A,
      conflict: true,
      lagging: [true, false, 2, A],
      resolved: [],
    })
    const again = loadPrState(path)
    assert.ok(again)
    assert.deepEqual(poll(s, again), [])
  })

  test('a state from before resolved threads were kept tells no old reply', () => {
    const path = join(b.cache, 'old.json')
    writeFileSync(path, JSON.stringify({ comments: ['rc:1'], events: [] }))
    const st = loadPrState(path)
    assert.ok(st)
    const first = comment('rc:1', { resolved: true, thread: 't1' })
    const oldReply = comment('rc:2', { body: 'thanks, resolving', resolved: true, thread: 't1' })
    assert.deepEqual(poll(snap({ comments: [first, oldReply] }), st), [])
    assert.deepEqual(poll(snap({ comments: [first, oldReply, comment('rc:3', { body: 'one more thing', resolved: true, thread: 't1' })] }), st), ['[comment] @alice: "one more thing" id=rc:3 https://x/rc:3'])
    savePrState(path, st)
    assert.equal(UPGRADED in JSON.parse(readFileSync(path, 'utf8')), false)
  })
})

function stand(snaps: (Snap | Error)[], before?: (left: number) => void): PrForge {
  return {
    host: 'github.com',
    project: PROJECT,
    cli: 'gh',
    me: async () => 'me',
    problem: () => null,
    mergeRun: async () => ({ checks: [], runs_open: false, url: '' }),
    snapshot: async () => {
      before?.(snaps.length)
      const s = snaps.shift()
      if (!s) throw new Error('no more snapshots')
      if (s instanceof Error) throw s
      return s
    },
  }
}

async function watch(forge: PrForge, ...argv: string[]): Promise<[number, string[]]> {
  return watchWith(forge, {}, ...argv)
}

async function watchWith(forge: PrForge, deps: Partial<PrDeps>, ...argv: string[]): Promise<[number, string[]]> {
  const c = capture()
  const code = await main([URL, ...argv], { write: c.write, sleep: async () => {}, parseUrl: () => [forge, 91], findRemote: async () => 'origin', preflight: false, takeLock: async () => ({}), desk: localDesk(), ...deps })
  return [code, c.lines]
}

const ON = 'clean rebase on: rebase whenever the branch is behind its base (its push waits for approval), conflicted rebase on: resolve conflicts (its push waits for approval), ci fixes on: fix a failure the code caused (its push waits for approval), manual jobs off: don\'t propose one, nor a deployment'
const SETTINGS_LINE = `[settings] comment rules, first match wins: 1. anyone: address without asking, reply rules, first match wins: 1. anyone: propose the reply for approval, ${ON}`
const saved = (...a: Parameters<typeof rulesWith>): string => JSON.stringify({ automations: rulesWith(...a) })

describe('the watch loop', () => {
  test('a later push by another session brings its handoff once; earlier ones and its own do not', async () => {
    const put = (at: number, session: string, text: string) => recordHandoff(URL, { at, session, isOpening: at === 1, text }, at)
    put(1, 'writer', 'Told in the prompt.')
    const push = (i: number) => {
      if (i !== 2) return
      put(2, 'writer', 'Dropped the cache:\nit went stale.')
      put(3, 's1', 'My own push.')
    }
    const [, lines] = await watch(stand([snap(), snap({ sha: B }), snap({ sha: B }), snap({ state: 'merged', sha: B })], push), '--session', 's1')
    assert.deepEqual(lines.filter(l => l.startsWith('[handoff]')), ['[handoff] Dropped the cache: it went stale.'])
    const [, again] = await watch(stand([snap({ state: 'merged', sha: B })]), '--session', 's1')
    assert.deepEqual(again.filter(l => l.startsWith('[handoff]')), [])
  })

  test('a whole watch', async () => {
    const [code, lines] = await watch(stand([snap({ checks: [chk(3, 'test', 'unit', 'failed')], comments: [comment('rc:1')] }), snap({ state: 'merged' })]), '--session', 's1', '--interval', '15')
    assert.equal(code, 0)
    assert.deepEqual(lines, [
      `[watch] attached ${URL} "Add pagination", branch feat -> main, head ${A}, remote origin, 1 open comment(s), polling every 15s`,
      SETTINGS_LINE,
      '[failed] unit (stage test) id=3 https://ci/3 | test ✗',
      '[pipeline] failed for aaaaaaaa, 1 of 1 checks failed: unit (stage test) | test ✗',
      '[comment] @alice: "nit" id=rc:1 https://x/rc:1',
      `[merged] ${URL}`,
    ])
  })

  test('a re-arm repeats nothing, and resumes with the saved facts', async () => {
    const forge = () =>
      stand([
        snap({ checks: [chk(3, 'test', 'unit', 'failed'), chk(5, 'deploy', 'go', 'manual')], comments: [comment('rc:1')], reviews: [{ id: 'rv:1', author: 'bob', state: 'approved', url: 'u' }], behind: 1, needs_rebase: true, conflict: true }),
        snap({ state: 'closed' }),
      ])
    const [, first] = await watch(forge(), '--session', 's1')
    assert.deepEqual(
      first.map(l => l.split(' ')[0]),
      ['[watch]', '[settings]', '[conflict]', '[behind]', '[failed]', '[manual]', '[review]', '[comment]', '[closed]'],
    )
    setNotes(notesPath(prBase({ host: 'github.com', project: PROJECT }, 91), 's1'), ['lease_sha=abc'])
    const [, again] = await watch(forge(), '--session', 's1')
    assert.deepEqual(
      again.map(l => l.split(' ')[0]),
      ['[watch]', '[settings]', '[closed]'],
    )
    assert.ok(again[0].startsWith(`[watch] resumed ${URL}`))
    assert.ok(again[0].endsWith('| saved: lease_sha abc, branch feat, remote origin, base main, base_remote origin'), again[0])
  })

  test('a merge removes the clean babysit worktree when Settings say so, and the merged line tells', async () => {
    const clone = join(b.cache, 'clone')
    const worktree = join(clone, '.claude', 'worktrees', 'babysit-91')
    mkdirSync(worktree, { recursive: true })
    const real = realpathSync(worktree)
    setNotes(notesPath(prBase({ host: 'github.com', project: PROJECT }, 91), 's1'), [`worktree=${worktree}`, `clone=${clone}`])
    const ran: string[] = []
    const git = (_cwd: string, args: string[]) => {
      ran.push(args.join(' '))
      const out = args[0] === 'worktree' && args[1] === 'list' ? `worktree ${realpathSync(clone)}\nbranch refs/heads/main\n\nworktree ${real}\nbranch refs/heads/babysit-PR91\n` : args[0] === 'rev-list' ? '0\n' : ''
      return { ok: true, out, err: '', exit: 0 }
    }
    const [, off] = await watchWith(stand([snap({ state: 'merged' })]), { git }, '--session', 's1')
    assert.equal(off.at(-1), `[merged] ${URL}`)
    assert.deepEqual(ran, [])
    writeFileSync(b.settings, saved({ 'github-merged-monitor-clean': { isOn: true } }))
    const [, on] = await watchWith(stand([snap({ state: 'merged' })]), { git }, '--session', 's1')
    assert.equal(on.at(-1), `[merged] ${URL} | worktree ${real} and branch babysit-PR91 removed`)
    assert.deepEqual(ran, ['worktree list --porcelain', 'status --porcelain', 'rev-list --count HEAD --not --remotes', `worktree remove ${real}`, 'branch -D babysit-PR91'])
  })

  test('once has no settings line, saves nothing, and ends after one poll', async () => {
    const [code, lines] = await watch(stand([snap(), snap()]), '--once')
    assert.equal(code, 0)
    assert.equal(lines.length, 1)
    assert.ok(lines[0].startsWith('[watch] attached '))
    assert.equal(existsSync(join(b.cache, 'pr-babysit')), false)
  })

  test('comment rules join the settings line, in order', async () => {
    writeFileSync(b.settings, saved({ 'github-comment-rest-fix': { act: 'askFirst' } }, [aRule('github', 'comment', '@renovate[bot]', 'ignore'), aRule('github', 'comment', '@alice', 'fix'), aRule('github', 'answer', '@alice', 'leave'), aRule('gitlab', 'comment', '@gitlab-only', 'ignore')]))
    const [, lines] = await watch(stand([snap({ state: 'merged' })]), '--session', 's1')
    assert.equal(
      lines[1],
      `[settings] comment rules, first match wins: 1. renovate[bot]: ignore, no fix and no reply; 2. alice: address without asking; 3. anyone else: ask before fixing, reply rules, first match wins: 1. alice: never propose a reply, keep it for the briefing; 2. anyone else: propose the reply for approval, ${ON}`,
    )
  })

  test('settings are told again when they change, the agent policy too', async () => {
    const change = (left: number) => {
      if (left === 1) writeFileSync(b.settings, saved({ 'github-comment-rest-fix': { act: 'reply' }, 'github-behind-clean-rebase': { gate: 'auto' }, 'github-behind-conflict-rebase': { isOn: false }, 'github-fails-monitored-fix': { isOn: false }, 'github-flaky-pr-retry': { isOn: false }, 'github-pushed-local-move': { isOn: false }, 'github-answer-rest-reply': { gate: 'agent' } }))
    }
    const [, lines] = await watch(stand([snap(), snap({ state: 'merged' })], change), '--session', 's1')
    assert.deepEqual(lines.slice(1), [
      SETTINGS_LINE,
      "[settings] comment rules, first match wins: 1. anyone: reply only, no fix, reply rules, first match wins: 1. anyone: propose the reply, then approve it yourself once it's right, clean rebase on: rebase whenever the branch is behind its base (its push goes out without asking), conflicted rebase off: on a conflict abort the rebase and leave it to the user, ci fixes off: report a failure the code caused, don't fix it, retries off: don't propose one, moves off: don't propose one, manual jobs off: don't propose one, nor a deployment",
      `[merged] ${URL}`,
    ])
  })

  test('failed polls tell [error] at the Settings count, and fractions read as the default', async () => {
    writeFileSync(b.settings, '{"prBabysit.errorAfter": 2}')
    const [, lines] = await watch(stand([down(), down(), down(), snap({ state: 'merged' })]), '--session', 's1')
    assert.deepEqual(lines.filter(l => l.startsWith('[error]')), ['[error] API calls failed 2 polls in a row, still retrying: down'])
    writeFileSync(b.settings, '{"prBabysit.interval": 30.5, "prBabysit.errorAfter": 1.5}')
    const [, more] = await watch(stand([...Array.from({ length: 5 }, down), snap({ state: 'merged' })]), '--session', 's2')
    assert.deepEqual(more.filter(l => l.startsWith('[error]')), ['[error] API calls failed 5 polls in a row, still retrying: down'])
    assert.match(more.at(-3) ?? '', /polling every 60s/)
  })

  test('a reply it cannot read is retried', async () => {
    const [code, lines] = await watch(stand([new ShapeError('no "head" in the answer'), new TypeError("Cannot read properties of null (reading 'sha')"), snap({ state: 'merged' })]), '--session', 's1')
    assert.deepEqual([code, lines.at(-1)], [0, `[merged] ${URL}`])
  })

  test('an auth error mid watch ends it', async () => {
    const [code, lines] = await watch(stand([snap(), new AuthError('HTTP 401: Bad credentials', 'auth', ['gh', 'api'], 1)]), '--session', 's1', '--interval', '15')
    assert.deepEqual([code, lines.at(-1)], [2, `[auth] ${loginHint('gh', 'github.com')} (HTTP 401: Bad credentials)`])
  })

  function propose(id: string, fields: Record<string, unknown> = {}): string {
    const dir = join(b.root, 'state', 'dominus', 'approvals')
    mkdirSync(dir, { recursive: true })
    const p: Record<string, unknown> = { id, kind: 'reply', session: 's1', pr: { key: 'github.com/jd/gizmo#91' }, status: 'done', title: 'Reply to @alice', result: { message: 'Posted the reply to @alice' }, reported: false, ...fields }
    for (const k of Object.keys(p)) if (p[k] === null) delete p[k]
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(p))
    return join(dir, `${id}.json`)
  }

  test('approval outcomes are told between polls and leave; a malformed one costs the others nothing', async () => {
    const good = propose('1-reply-good')
    const bad = propose('2-reply-bad', { title: null })
    const later = propose('3-reply-later', { title: 'Reply to @bob', result: { message: 'Posted the reply to @bob' } })
    const [, lines] = await watch(stand([snap(), snap({ state: 'merged' })]), '--session', 's1', '--interval', '15')
    assert.deepEqual(
      lines.filter(l => l.startsWith('[approval]')),
      [
        '[approval] reply 1-reply-good (Reply to @alice) approved: Posted the reply to @alice',
        `[approval] proposal 2-reply-bad can't be read (no "title" in the answer); withdraw it with the withdraw_proposal tool (id 2-reply-bad)`,
        '[approval] reply 3-reply-later (Reply to @bob) approved: Posted the reply to @bob',
      ],
    )
    assert.deepEqual([existsSync(good), existsSync(bad), existsSync(later)], [false, true, false])
  })

  test('an outcome is told and settled under the proposal’s lock; a held lock leaves it for the next look', async () => {
    const key = 'github.com/jd/gizmo#91'
    const dir = join(b.root, 'state', 'dominus', 'approvals')
    const removed = propose('5-reply-done')
    const kept = propose('6-reply-failed', { status: 'failed', result: { message: 'no' } })
    const free = (id: string): boolean => {
      try {
        return withFileLock(join(dir, `${id}.json`), () => true, { timeoutMs: 0 })
      } catch {
        return false
      }
    }
    const release = lockSync(`${removed}.lock`, { staleMs: 2000 })
    const later = Date.now() / 1000 + 60
    utimesSync(`${removed}.lock`, later, later)
    const there: boolean[] = []
    const tell = () => void there.push(existsSync(removed) && JSON.parse(readFileSync(kept, 'utf8')).reported !== true)
    const first = await tellOutcomes(localDesk(), key, 's1', tell)
    release()
    assert.deepEqual([first.map(o => o.id), existsSync(removed)], [['5-reply-done', '6-reply-failed'], true])
    assert.deepEqual(there, [true, true], 'Tell an outcome before its proposal is settled, or a watcher stopped in between never tells it')
    assert.equal(JSON.parse(readFileSync(kept, 'utf8')).reported, true)
    assert.deepEqual([await tellOutcomes(localDesk(), key, 's1', tell), existsSync(removed)], [[], false], 'What is already told is settled at the next look, and not told again')
    assert.deepEqual([free('5-reply-done'), free('6-reply-failed')], [true, true])
  })

  test('a scheduled retry is told once, stays for Dominus to run, and goes when the PR merges', async () => {
    const held = propose('4-retry-held', { kind: 'retry', status: 'scheduled', title: 'Retry job: unit', result: { message: 'Runs when run 5 ends' } })
    let kept = false
    const forge = stand([snap(), snap(), snap({ state: 'merged' })], n => {
      if (n === 2) kept = existsSync(held)
    })
    const [, lines] = await watch(forge, '--session', 's1', '--interval', '15')
    assert.deepEqual(lines.filter(l => l.startsWith('[approval]')), ["[approval] retry 4-retry-held (Retry job: unit) scheduled: Runs when run 5 ends. Dominus runs it then; don't propose it again"])
    assert.deepEqual([kept, existsSync(held)], [true, false])
  })

  test('a job that failed for an older head is told once and leaves; one that can be tried again stays', async () => {
    const final = propose('7-retry-old', { kind: 'retry', status: 'failed', title: 'Retry job: unit', result: { message: 'unit is from an older head', isFinal: true } })
    const told = propose('8-retry-told', { kind: 'retry', status: 'failed', title: 'Retry job: lint', result: { message: 'lint is from an older head', isFinal: true }, reported: true })
    const again = propose('9-retry-again', { kind: 'retry', status: 'failed', title: 'Retry job: e2e', result: { message: 'HTTP 502' } })
    propose('9-reply-unsure', { kind: 'reply', status: 'failed', title: 'Reply', result: { message: 'no answer', isForUser: true } })
    const key = 'github.com/jd/gizmo#91'
    assert.deepEqual(
      (await tellOutcomes(localDesk(), key, 's1', () => {})).map(o => o.text),
      [
        "retry 7-retry-old (Retry job: unit) failed: unit is from an older head. It can't be tried again, so it left Approvals; go by the newest head's pipeline",
        "reply 9-reply-unsure (Reply) failed: no answer. Don't propose it again: the user checks whether it's there, and tries again from Approvals",
        'retry 9-retry-again (Retry job: e2e) failed: HTTP 502. Work out why, fix what you can, and propose it again',
      ],
    )
    assert.deepEqual([existsSync(final), existsSync(told), existsSync(again)], [false, false, true])
  })

  test('a merged PR withdraws its waiting proposals', async () => {
    propose('p1', { kind: 'retry', status: 'pending' })
    propose('p2', { kind: 'retry', status: 'pending', pr: { key: 'github.com/jd/gizmo#910' } })
    await watch(stand([snap({ state: 'merged' })]), '--session', 's1')
    assert.deepEqual(readdirSync(join(b.root, 'state', 'dominus', 'approvals')), ['p2.json'])
  })

  test('a push withdraws the waiting job approvals of the old head’s pipeline and keeps the rest', async () => {
    propose('old-deploy', { kind: 'deploy', status: 'pending', job: { id: '7', sha: A } })
    propose('old-manual', { kind: 'manual', status: 'pending', job: { id: '8', sha: A } })
    propose('new-deploy', { kind: 'deploy', status: 'pending', job: { id: '9', sha: B } })
    propose('no-sha', { kind: 'retry', status: 'pending', job: { id: '10' } })
    propose('old-failed', { kind: 'retry', status: 'failed', job: { id: '11', sha: A }, reported: true })
    propose('a-reply', { kind: 'reply', status: 'failed', reported: true })
    propose('new-failed', { kind: 'retry', status: 'failed', job: { id: '15', sha: B }, reported: true })
    propose('other-pr', { kind: 'deploy', status: 'pending', job: { id: '12', sha: A }, pr: { key: 'github.com/jd/gizmo#910' } })
    propose('its-run', { kind: 'retry', status: 'pending', job: { id: '13', sha: A, pr_number: 91 }, pr: { key: 'github.com/jd/gizmo/pipelines/5' } })
    propose('other-run', { kind: 'retry', status: 'pending', job: { id: '14', sha: A, pr_number: 910 }, pr: { key: 'github.com/jd/gizmo/pipelines/6' } })
    const dir = join(b.root, 'state', 'dominus', 'approvals')
    let left: string[] = []
    const forge = stand([snap(), snap({ sha: B }), snap({ sha: B, state: 'merged' })], n => {
      if (n === 1) left = readdirSync(dir).sort()
    })
    const [, lines] = await watch(forge, '--session', 's1')
    assert.deepEqual(left, ['a-reply.json', 'new-deploy.json', 'new-failed.json', 'no-sha.json', 'other-pr.json', 'other-run.json'])
    assert.deepEqual(
      lines.filter(l => l.startsWith('[push]') || l.startsWith('[superseded]')),
      [`[push] head moved to bbbbbbbb`, `[superseded] withdrew 4 waiting approval(s) for an older head's pipeline: its-run, old-deploy, old-failed, old-manual`],
    )
  })

  test('while Dominus is down the watch goes on, and tells an outcome once it is back', async () => {
    const done = propose('5-reply-back')
    let isUp = false
    const gone = () => {
      if (!isUp) throw new Unreachable('connect ECONNREFUSED')
      return localDesk()
    }
    const desk: Desk = {
      ...localDesk(),
      outcomes: async (...a) => gone().outcomes(...a),
      handoffs: async url => gone().handoffs(url),
      withdraw: async w => gone().withdraw(w),
    }
    const forge = stand([snap(), snap(), snap(), snap({ state: 'merged' })], n => {
      isUp = n < 3
    })
    const [code, lines] = await watchWith(forge, { desk }, '--session', 's1', '--interval', '15')
    assert.deepEqual([code, lines.filter(l => l.startsWith('[approval]')).length, lines.at(-1)], [0, 1, `[merged] ${URL}`])
    assert.equal(existsSync(done), false)
  })

  test('a watcher stopped before the old head’s approvals are withdrawn does it when it runs again', async () => {
    propose('old-deploy', { kind: 'deploy', status: 'pending', at: 1, job: { id: '7', sha: A } })
    const desk: Desk = { ...localDesk(), withdraw: () => Promise.reject(new Error('stopped here')) }
    await assert.rejects(watchWith(stand([snap(), snap({ sha: B })]), { desk }, '--session', 's1'), /stopped here/)
    let left: string[] = []
    await watch(stand([snap({ sha: B }), snap({ sha: B, state: 'merged' })], n => {
      if (n === 1) left = readdirSync(join(b.root, 'state', 'dominus', 'approvals'))
    }), '--session', 's1')
    assert.deepEqual(left, [])
  })

  test('an approval withdrawn while being approved stays', () => {
    propose('6-push-running', { kind: 'push', status: 'pending', running: { pid: process.pid } })
    assert.deepEqual(watched().withdraw({ what: 'everything', pr: 'github.com/jd/gizmo#91' }), [])
  })
})

describe('reading through dominusd', () => {
  function dominusd(marks: (string | null)[]) {
    let t = 0
    const seen = { polls: 0, reads: 0 }
    const hosts = (): HostResult[] => {
      const mark = marks[Math.min(seen.polls, marks.length - 1)]
      seen.polls++
      t += 60_000
      return [{ forge: 'gh', host: 'github.com', me: 'me', at: t, ms: 1, ok: true, prs: mark === null ? [] : [{ repo: PROJECT, number: 91, mark } as Pr] }]
    }
    const forge = (snaps: Snap[]) => stand(snaps, () => seen.reads++)
    return { deps: { hosts, now: () => t }, seen, forge }
  }

  test('while the mark stays, the PR is read again only once five minutes have passed', async () => {
    const d = dominusd(['m1', 'm1', 'm1', 'm2'])
    const [code, lines] = await watchWith(d.forge([snap(), snap({ comments: [comment('ic:1')] }), snap({ state: 'merged' })]), d.deps, '--session', 's1')
    assert.equal(code, 0)
    assert.deepEqual(lines.map(l => l.split(' ')[0]), ['[watch]', '[settings]', '[comment]', '[merged]'])
    assert.deepEqual(d.seen, { polls: 9, reads: 3 })
  })

  test('a PR missing from the read is read every poll', async () => {
    const d = dominusd([null])
    await watchWith(d.forge([snap(), snap(), snap({ state: 'merged' })]), d.deps, '--session', 's1')
    assert.deepEqual(d.seen, { polls: 3, reads: 3 })
  })

  test('an approval that ran reads the PR at the next poll, though the mark stayed', async () => {
    const d = dominusd(['m1'])
    let ran = true
    const outcomes = async () => {
      const now = ran ? [{ id: '1-push', seen: 'a', text: 'push 1-push approved', ran: true }] : []
      ran = false
      return now
    }
    await watchWith(d.forge([snap(), snap({ state: 'merged' })]), { ...d.deps, desk: { ...localDesk(), outcomes } }, '--session', 's1')
    assert.deepEqual(d.seen, { polls: 2, reads: 2 })
  })

  test('once reads the PR whatever the mark', async () => {
    const d = dominusd(['m1'])
    await watchWith(d.forge([snap()]), d.deps, '--once')
    assert.deepEqual(d.seen, { polls: 0, reads: 1 })
  })
})

describe('the command against a fake gh and glab', () => {
  async function cli(url: string, ...argv: string[]): Promise<[number, string[]]> {
    const clone = b.clone(['origin', url.includes('github') ? CLONE_URL : 'git@gitlab.com:grp/sub/gizmo.git'])
    const c = capture()
    const code = await main([url, '-C', clone, ...argv], { write: c.write, sleep: async () => {}, desk: localDesk() })
    return [code, c.lines]
  }

  test('one GitHub poll prints every open event, in nine calls', async () => {
    b.routes(fixture('github_pr.json'))
    const [code, lines] = await cli(GH_URL, '--once')
    const run = 'https://github.com/jd/gizmo/actions/runs'
    const tail = ' | CI ✗ · QA ⏳ · Deploy ⏸ · ci/jenkins ✗ · coverage ⏳ · license/cla ✓'
    assert.equal(code, 0)
    assert.deepEqual(lines, [
      `[watch] attached ${GH_URL} "Add pagination to the list endpoint", branch feat/pagination -> main, head ${GH_SHA}, remote origin, 7 open comment(s), polling every 60s`,
      '[behind] feat/pagination is 3 commit(s) behind main, and the host requires a rebase before merge',
      `[failed] CI / unit id=102 ${run}/1/job/102${tail}`,
      `[manual] Deploy / staging id=105 ${run}/3/job/105${tail}`,
      `[failed] ci/jenkins id=status:ci/jenkins https://jenkins.example.com/job/9${tail}`,
      `[manual] workflow Fork CI (action required) id=run:900 ${run}/900${tail}`,
      `[review] @bob approved ${GH_URL}#pullrequestreview-7001`,
      `[review] @carol changes requested ${GH_URL}#pullrequestreview-7002`,
      `[comment] @alice on src/api/list.py:42: "This loads every row before slicing. Use LIMIT/OFFSET." id=rc:2001 ${GH_URL}#discussion_r2001`,
      `[comment] @coderabbitai[bot] on README.md: "Consider documenting the page size." id=rc:2004 ${GH_URL}#discussion_r2004`,
      `[comment] @ghost on README.md: "deleted user" id=rc:2005 ${GH_URL}#discussion_r2005`,
      `[comment] @github-actions[bot]: "Coverage: 81%" id=ic:5001 ${GH_URL}#issuecomment-5001`,
      `[comment] @carol: "Can this land before Friday?" id=ic:5002 ${GH_URL}#issuecomment-5002`,
      `[comment] @carol on review summary: "Please add tests for page 2." id=rv:7002 ${GH_URL}#pullrequestreview-7002`,
      `[comment] @erin on review summary: "Superseded." id=rv:7004 ${GH_URL}#pullrequestreview-7004`,
    ])
    const GH = 'repos/jd/gizmo'
    assert.deepEqual(b.paths(), [
      ['gh', 'GET', 'user'],
      ['gh', 'GET', `${GH}/pulls/91`],
      ['gh', 'GET', `${GH}/compare/main...${GH_SHA}`],
      ['gh', 'GET', `${GH}/commits/${GH_SHA}/check-runs?per_page=100&page=1`],
      ['gh', 'GET', `${GH}/commits/${GH_SHA}/status`],
      ['gh', 'GET', `${GH}/actions/runs?head_sha=${GH_SHA}&per_page=100`],
      ['gh', 'GET', 'graphql'],
      ['gh', 'GET', `${GH}/issues/91/comments?per_page=100&page=1`],
      ['gh', 'GET', `${GH}/pulls/91/reviews?per_page=100&page=1`],
    ])
    const graphql = b.calls().find(c => c.path === 'graphql')
    assert.deepEqual(graphql?.argv.slice(-6), ['-f', 'owner=jd', '-f', 'name=gizmo', '-F', 'number=91'])
  })

  test('one GitLab poll prints every open event, in six calls', async () => {
    b.routes(fixture('gitlab_mr.json'))
    const [code, lines] = await cli(GL_URL, '--once', '--stuck-after', '30')
    const jobs = 'https://gitlab.com/grp/sub/gizmo/-/jobs'
    const tail = ' | build ✓ · test ⏳ · deploy ⏸ · post · qa ⏳'
    assert.equal(code, 0)
    assert.deepEqual(lines, [
      `[watch] attached ${GL_URL} "Add pagination to the list endpoint", branch feat/pagination -> main, head ${GL_SHA}, remote origin, 3 open comment(s), polling every 60s`,
      '[behind] feat/pagination is 4 commit(s) behind main, and the host requires a rebase before merge',
      `[failed] lint (stage test) (allowed to fail) id=12 ${jobs}/12${tail}`,
      `[stuck] e2e (stage test) has waited 40 min for a runner id=14 ${jobs}/14${tail}`,
      `[manual] deploy:staging (stage deploy) id=15 ${jobs}/15${tail}`,
      `[review] @bob approved ${GL_URL}`,
      `[comment] @alice on src/api/list.py:42: "This loads every row before slicing." id=note:301 ${GL_URL}#note_301`,
      `[comment] @carol: "Can this land before Friday?" id=note:305 ${GL_URL}#note_305`,
      `[comment] @dave on README.md: "Document the page size." id=note:306 ${GL_URL}#note_306`,
    ])
    assert.deepEqual(b.paths().map(p => p[2]), [
      'user',
      `${GL_PROJ}/merge_requests/91?include_diverged_commits_count=true`,
      `${GL_PROJ}/pipelines/555/jobs?per_page=100&page=1`,
      `${GL_PROJ}/pipelines/555/bridges?per_page=100&page=1`,
      `${GL_PROJ}/merge_requests/91/discussions?per_page=100&page=1`,
      `${GL_PROJ}/merge_requests/91/approvals`,
    ])
  })

  test('a session saves its state and notes in the cache, which a re-arm keeps', async () => {
    const routes = fixture('github_pr.json')
    Object.assign(routes['repos/jd/gizmo/pulls/91'] as object, { merged: false, state: 'closed' })
    b.routes(routes)
    const [code, lines] = await cli(GH_URL, '--session', 's1', '--interval', '15')
    assert.equal(code, 0)
    assert.deepEqual(lines.map(l => l.split(' ')[0]), ['[watch]', '[settings]', '[closed]'])
    const base = prBase({ host: 'github.com', project: PROJECT }, 91)
    assert.deepEqual(loadNotes(notesPath(base, 's1')), { branch: 'feat/pagination', remote: 'origin', base: 'main', base_remote: 'origin' })
    assert.equal(JSON.parse(readFileSync(`${base}.lock-holder`, 'utf8')).session, 's1')
    assert.equal(JSON.parse(readFileSync(`${base}.s1.json`, 'utf8')).sha, GH_SHA)
    const set = capture()
    assert.equal(await main([GH_URL, '--session', 's1', '--set', 'remote=fork'], { write: set.write }), 0)
    assert.deepEqual(set.lines, ['[saved] branch feat/pagination, remote fork, base main, base_remote origin'])
    const [, again] = await cli(GH_URL, '--session', 's1', '--interval', '15')
    assert.ok(again[0].includes(', remote fork,'), again[0])
  })

  test('another session holding the lock is busy, before any API call', async () => {
    b.routes(fixture('github_pr.json'))
    const base = prBase({ host: 'github.com', project: PROJECT }, 91)
    const held = await takeLock(base, 's1')
    assert.ok(held)
    try {
      assert.deepEqual(await cli(GH_URL, '--session', 's2'), [2, [`[busy] ${GH_URL} is already being babysat by another session`]])
      assert.deepEqual(b.calls(), [])
      assert.equal((await cli(GH_URL, '--once'))[0], 0)
    } finally {
      held.release()
    }
  })

  test('a refused token is [auth], an unreachable host [setup]', async () => {
    b.routes({ user: { _exit: 1, _stderr: 'HTTP 401: Bad credentials (https://api.github.com/user)' } })
    assert.deepEqual(await cli(GH_URL, '--once'), [
      2,
      [
        "[auth] gh isn’t logged in to github.com, or its token lacks a permission this needs. Run `gh auth login --hostname github.com` in a terminal or press Log in in Settings › GitHub (the README’s Tokens section lists the permissions), then try again (HTTP 401: Bad credentials (https://api.github.com/user))",
      ],
    ])
    b.routes({ user: { _exit: 1, _stderr: 'error connecting to api.github.com\ncheck your internet connection' } })
    assert.deepEqual(await cli(GH_URL, '--once'), [2, ['[setup] cannot reach github.com through gh: check your internet connection']])
  })

  test('preflight, a clone without the remote, a link that isn’t a PR, and a missing session', async () => {
    const restoreTools = b.apply({ PATH: b.tools })
    try {
      assert.deepEqual(await cli(GH_URL, '--once'), [2, ['[setup] gh is not installed. Install it, then start the watcher again.']])
    } finally {
      restoreTools()
    }
    const clone = b.clone(['origin', 'git@github.com:someone/else.git'])
    const c = capture()
    assert.equal(await main([GH_URL, '-C', clone, '--once'], { write: c.write }), 2)
    assert.deepEqual(c.lines, [`[setup] ${clone} has no git remote for github.com/jd/gizmo. Run from a clone of that repo, or pass -C <path>.`])
    for (const url of ['https://github.com/jd/gizmo/pulls', 'https://gitlab.com/a/b/merge_requests/1', 'not a url']) assert.deepEqual(await cli(url, '--once'), [2, [`[setup] not a PR URL: ${url}`]])
    await assert.rejects(main([GH_URL], { write: () => {} }), (e: unknown) => e instanceof Usage && e.code === 2 && e.text.includes('--session is required unless --once'))
  })

  test('--session defaults to the Claude Code session', async () => {
    const r = b.apply({ CLAUDE_CODE_SESSION_ID: 'claude-7' })
    try {
      const c = capture()
      assert.equal(await main([GH_URL, '--set', 'lease_sha=abc'], { write: c.write }), 0)
      assert.deepEqual(c.lines, ['[saved] lease_sha abc'])
      assert.equal(existsSync(join(b.cache, 'pr-babysit', 'github.com_jd_gizmo_91.claude-7.notes.json')), true)
    } finally {
      r()
    }
  })
})

describe('the forge side', () => {
  test('find the clone’s remote by host and path, or by an ssh alias', async () => {
    const forge = { host: 'github.com', project: 'org/repo' }
    const remote = (out: string) => findRemote(forge, '.', async () => out)
    assert.equal(await remote('origin\tgit@github-work:org/repo.git (fetch)\n'), 'origin')
    assert.equal(await remote('origin\tgit@github.com-work:org/repo.git (fetch)\n'), 'origin')
    assert.equal(await remote('origin\tgit@git.corp.example:org/repo.git (fetch)\n'), null)
    assert.equal(await remote('origin\tgit@github-work:org/repo.git (fetch)\nwork\tgit@github-other:org/repo.git (fetch)\n'), null)
    assert.equal(await findRemote({ host: 'gitlab.internal:8443', project: 'x/y' }, '.', async () => 'origin\tgit@gitlab.internal:x/y.git (fetch)\n'), 'origin')
  })

  test('a GitHub snapshot reads conflicts, forks and paging', async () => {
    const routes = fixture('github_pr.json')
    b.routes(routes)
    const gh = new PrGitHub('github.com', PROJECT, LOG)
    const s = await gh.snapshot(91)
    assert.deepEqual([s.conflict, s.needs_rebase, s.behind, s.runs_open, s.fork], [false, true, 3, true, false])
    assert.equal(s.comments.length, 9)
    assert.deepEqual(s.reviews.map(r => r.id), ['rv:7001', 'rv:7002'])
    Object.assign(routes['repos/jd/gizmo/pulls/91'] as object, { merged: true, state: 'closed', merge_commit_sha: 'c'.repeat(40) })
    b.routes(routes)
    b.resetCalls()
    const done = await gh.snapshot(91)
    assert.deepEqual([done.state, done.merged_sha], ['merged', 'c'.repeat(40)])
    assert.deepEqual(b.paths(), [['gh', 'GET', 'repos/jd/gizmo/pulls/91']])
  })

  test('a commit with more than 30 statuses has them all read, because GitHub’s combined status lists only 30', async () => {
    const at = `repos/jd/gizmo/commits/${GH_SHA}`
    const all = Array.from({ length: 31 }, (_, n) => ({ context: `ci/${n}`, state: n === 30 ? 'failure' : 'success' }))
    b.routes({
      [`${at}/check-runs`]: { check_runs: [] },
      [`${at}/status`]: { total_count: 31, statuses: all.slice(0, 30) },
      [`${at}/status?per_page=100&page=1`]: { total_count: 31, statuses: all },
      [`repos/jd/gizmo/actions/runs?head_sha=${GH_SHA}&per_page=100`]: { workflow_runs: [] },
    })
    const checks = await new PrGitHub('github.com', PROJECT, LOG).checks(GH_SHA)
    assert.deepEqual([checks.length, checks.at(-1)?.status], [31, 'failed'])
  })

  test('a GitLab snapshot of a merged-results pipeline lists its jobs', async () => {
    const routes = fixture('gitlab_mr.json')
    const mr = routes[`${GL_PROJ}/merge_requests/91?include_diverged_commits_count=true`] as Record<string, unknown>
    const merge = 'm'.repeat(40)
    routes[`${GL_PROJ}/repository/commits/${merge}`] = { id: merge, parent_ids: ['t'.repeat(40), mr.sha] }
    mr.head_pipeline = { id: 555, sha: merge, ref: 'refs/merge-requests/91/merge' }
    b.routes(routes)
    assert.ok((await new PrGitLab('gitlab.com', GROUP_PROJECT, LOG).snapshot(91)).checks.length)
    mr.head_pipeline = { id: 555, sha: merge, ref: 'refs/merge-requests/92/merge' }
    b.routes(routes)
    assert.deepEqual((await new PrGitLab('gitlab.com', GROUP_PROJECT, LOG).snapshot(91)).checks, [])
  })

  test('after a merge, a GitLab watch reads the newest pipeline of the merge commit on its base', async () => {
    const routes = fixture('gitlab_mr.json')
    const sha = 'c'.repeat(40)
    const mr = routes[`${GL_PROJ}/merge_requests/91?include_diverged_commits_count=true`] as Record<string, unknown>
    const path = `${GL_PROJ}/pipelines?sha=${sha}&ref=main&order_by=id&sort=desc&per_page=1`
    const gl = new PrGitLab('gitlab.com', GROUP_PROJECT, LOG)
    for (const [how, over, want] of [['a merge commit', { merge_commit_sha: sha, squash_commit_sha: 'd'.repeat(40) }, sha], ['a squash', { merge_commit_sha: null, squash_commit_sha: sha }, sha], ['a fast-forward', { merge_commit_sha: null, squash_commit_sha: null }, mr.sha]] as const) {
      Object.assign(mr, { state: 'merged', ...over })
      b.routes(routes)
      assert.equal((await gl.snapshot(91)).merged_sha, want, how)
    }
    routes[path] = []
    b.routes(routes)
    assert.deepEqual(await gl.mergeRun(sha, 'main'), { checks: [], runs_open: false, url: '' })
    routes[path] = [{ id: 555, web_url: 'https://gitlab.com/grp/sub/gizmo/-/pipelines/555' }]
    b.routes(routes)
    const run = await gl.mergeRun(sha, 'main')
    assert.equal(run.url, 'https://gitlab.com/grp/sub/gizmo/-/pipelines/555')
    assert.ok(run.checks.length > 0)
  })

  test('only a watcher of this PR for the session is taken over', () => {
    assert.equal(isWatcher(1, 's1', () => ['node', '/x/backend/services/monitors/watchers/pr.ts', 'u', '--session', 's1']), true)
    assert.equal(isWatcher(1, 's1', () => ['node', '/x/backend/services/watchers/watch.ts', 'u', '--session', 's1']), true, 'one a version before this file moved still runs')
    assert.equal(isWatcher(1, 's1', () => ['python3', '/x/watch_pr.py', 'u', '--session=s1']), true)
    assert.equal(isWatcher(1, 's1', () => ['node', '/x/backend/services/monitors/watchers/watch.ts', 'u', '--session', 's1']), true)
    assert.equal(isWatcher(1, 's1', () => ['node', '/x/backend/services/monitors/watchers/pr.ts', 'u', '--session', 's2']), false)
    assert.equal(isWatcher(1, 's1', () => ['sleep', '60']), false)
    const gh = new PrGitHub('github.com', PROJECT, LOG)
    assert.equal(loginHint(gh.cli, gh.host).includes('gh auth login --hostname github.com'), true)
  })
})

test("a merged PR's babysit proposals expire, but not a reviewer's comment or a tester's Jira comment on it", () => {
  for (const kind of ['reply', 'push', 'retry', 'manual', 'deploy', 'move']) assert.equal(babysits({ kind }), true, kind)
  for (const kind of ['comment', 'jira']) assert.equal(babysits({ kind }), false, kind)
  assert.equal(babysits({ kind: 'comment', script: '/p/skills/pr-babysit/scripts/x' }), true, 'an old file names its skill')
  assert.equal(babysits({ kind: 'reply', script: '/p/skills/review/scripts/x' }), false)
})
