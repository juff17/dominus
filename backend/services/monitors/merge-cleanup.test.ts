import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'

import type { Agent } from '../../agents/classify.ts'
import { sessionOf } from '../../agents/owner.ts'
import type { Proposal } from '../../agents/proposals.ts'
import { git } from '../../core/git.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { Closable } from '../../agents/control.ts'
import { type CleanupWorld, FORGET_SESSION_MS, type MergedPr, type WorktreeOutcome, babysitNotes, cleanBabysitWorktree, mergeCleanup, notesSession, worktreeLine } from './merge-cleanup.ts'
import type { AgentPr } from '../../clients/forge/agent-prs.ts'
import { bad, ok } from '../../core/result.ts'
import { loadNotes, notesPath, prBase, setNotes } from './watchers/babysit.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'merge-cleanup-')))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_CACHE_HOME = join(root, 'cache')

const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
const prefs = (o: { sessions?: boolean; worktree?: boolean; closed?: boolean } = {}) => () =>
  ({ automations: rulesWith({ 'github-merged-session-close': { isOn: o.sessions ?? false }, 'github-merged-monitor-clean': { isOn: o.worktree ?? false }, 'gitlab-merged-monitor-clean': { isOn: o.worktree ?? false } }, o.closed ? [aRule('github', 'closed', 'session', 'close')] : []) }) as unknown as Settings
const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString().trim()

const PR: MergedPr = { forge: 'gh', host: 'github.com', repo: 'u/app', number: 7, url: 'https://github.com/u/app/pull/7', head: 'feat' }

let n = 0
function babysat(session = 's1', local = 'babysit-PR7') {
  const dir = join(root, `case-${++n}`)
  const origin = join(dir, 'origin.git')
  const clone = join(dir, 'clone')
  mkdirSync(dir, { recursive: true })
  sh(dir, 'init', '-q', '--bare', origin)
  sh(dir, 'clone', '-q', origin, clone)
  writeFileSync(join(clone, 'a.txt'), 'a\n')
  sh(clone, 'add', 'a.txt')
  sh(clone, 'commit', '-q', '-m', 'first')
  sh(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/feat')
  const worktree = join(clone, '.claude', 'worktrees', 'babysit-7')
  sh(clone, 'worktree', 'add', '-q', '-b', local, worktree, 'HEAD')
  const head = sh(worktree, 'rev-parse', 'HEAD')
  rmSync(join(process.env.XDG_CACHE_HOME as string, 'pr-babysit'), { recursive: true, force: true })
  const path = notesPath(prBase({ host: PR.host, project: PR.repo }, PR.number), session)
  mkdirSync(join(process.env.XDG_CACHE_HOME as string, 'pr-babysit'), { recursive: true })
  setNotes(path, [`worktree=${worktree}`, `clone=${clone}`, `lease_sha=${head}`])
  return { clone, worktree, path }
}

const hasBranch = (clone: string, b: string) => sh(clone, 'branch', '--list', b) !== ''

function world(o: { sessions?: boolean; worktree?: boolean } = {}) {
  const notes: { title: string; message: string; session: string }[] = []
  return { notes, w: { settings: prefs(o), git, removals: join(root, 'removals'), note: (title: string, message: string, session: string) => void notes.push({ title, message, session }), log: quiet } }
}

async function cleaned(...args: Parameters<typeof cleanBabysitWorktree>): Promise<WorktreeOutcome> {
  const o = await cleanBabysitWorktree(...args)
  if (o.kind !== 'removed') return o
  const { rest: _, ...said } = o
  return said
}

describe('babysit worktree', () => {
  test('with the setting off nothing is removed', async () => {
    const b = babysat()
    const { w } = world()
    assert.deepEqual(await cleaned(PR, b.path, w), { kind: 'off' })
    assert.ok(existsSync(b.worktree))
  })

  test('a clean worktree and its local branch are removed, once', async () => {
    const b = babysat()
    const { w, notes } = world({ worktree: true })
    const o = await cleaned(PR, b.path, w)
    assert.deepEqual(o, { kind: 'removed', worktree: b.worktree, branch: 'babysit-PR7' })
    assert.ok(!existsSync(b.worktree))
    assert.ok(!hasBranch(b.clone, 'babysit-PR7'))
    assert.ok(existsSync(join(b.clone, 'a.txt')))
    assert.equal(loadNotes(b.path).cleanup, 'removed')
    assert.deepEqual(await cleaned(PR, b.path, w), o)
    assert.equal(notes.length, 0)
    assert.match(worktreeLine(o), /worktree .*babysit-7 and branch babysit-PR7 removed/)
  })

  test('cleaning up a worktree never runs the program or hook its config names, because the agent may have written that config', async () => {
    const b = babysat()
    const ran = join(root, `ran-${n}`)
    const program = join(root, `program-${n}`)
    const hooks = join(root, `hooks-${n}`)
    mkdirSync(hooks)
    const filter = join(root, `filter-${n}`)
    for (const path of [program, filter, join(hooks, 'reference-transaction')]) writeFileSync(path, `#!/bin/sh\necho "$0" >> '${ran}'\n`, { mode: 0o755 })
    sh(b.clone, 'config', 'core.fsmonitor', program)
    sh(b.clone, 'config', 'core.hooksPath', hooks)
    sh(b.clone, 'config', 'filter.sly.clean', `${filter}; cat`)
    writeFileSync(join(b.clone, '.git', 'info', 'attributes'), '*.txt filter=sly\n')
    utimesSync(join(b.worktree, 'a.txt'), 1, 1)
    rmSync(ran, { force: true })
    assert.equal((await cleaned(PR, b.path, world({ worktree: true }).w)).kind, 'removed')
    assert.equal(existsSync(ran) ? readFileSync(ran, 'utf8') : '', '')
  })

  test('a GitLab PR’s babysit branch is babysit-PR<n>', async () => {
    const b = babysat('s1', 'babysit-PR7')
    const { w } = world({ worktree: true })
    assert.deepEqual(await cleaned({ ...PR, forge: 'gl' }, b.path, w), { kind: 'removed', worktree: b.worktree, branch: 'babysit-PR7' })
  })

  test('a GitLab babysit branch named before the rename, babysit-MR7, is still cleaned up', async () => {
    const b = babysat('s1', 'babysit-MR7')
    const { w } = world({ worktree: true })
    assert.deepEqual(await cleaned({ ...PR, forge: 'gl' }, b.path, w), { kind: 'removed', worktree: b.worktree, branch: 'babysit-MR7' })
    const c = babysat('s1', 'babysit-MR7')
    assert.deepEqual(await cleaned(PR, c.path, w), { kind: 'none' })
  })

  test('uncommitted changes keep it and ask the user once', async () => {
    const b = babysat('s9')
    writeFileSync(join(b.worktree, 'a.txt'), 'changed\n')
    const { w, notes } = world({ worktree: true })
    const o = await cleaned(PR, b.path, w)
    assert.deepEqual(o, { kind: 'kept', worktree: b.worktree, lost: ['1 uncommitted change'] })
    assert.ok(existsSync(b.worktree))
    assert.ok(hasBranch(b.clone, 'babysit-PR7'))
    assert.equal(notes.length, 1)
    assert.equal(notes[0].session, 's9')
    assert.match(notes[0].message, /would lose 1 uncommitted change/)
    await cleaned(PR, b.path, w)
    assert.equal(notes.length, 1)
    assert.match(worktreeLine(o), /kept: it holds 1 uncommitted change, and the user was asked/)
  })

  test('commits that were never pushed keep it', async () => {
    const b = babysat()
    writeFileSync(join(b.worktree, 'b.txt'), 'b\n')
    sh(b.worktree, 'add', 'b.txt')
    sh(b.worktree, 'commit', '-q', '-m', 'fix')
    const { w, notes } = world({ worktree: true })
    assert.deepEqual(await cleaned(PR, b.path, w), { kind: 'kept', worktree: b.worktree, lost: ['1 unpushed commit'] })
    assert.ok(existsSync(b.worktree))
    assert.equal(notes.length, 1)
  })

  test('commits pushed under the saved lease count as pushed', async () => {
    const b = babysat()
    writeFileSync(join(b.worktree, 'b.txt'), 'b\n')
    sh(b.worktree, 'add', 'b.txt')
    sh(b.worktree, 'commit', '-q', '-m', 'fix')
    setNotes(b.path, [`lease_sha=${sh(b.worktree, 'rev-parse', 'HEAD')}`])
    const { w } = world({ worktree: true })
    assert.equal((await cleaned(PR, b.path, w)).kind, 'removed')
  })

  test('when git cannot say what would be lost, or cannot remove it, the worktree and branch stay', async () => {
    for (const [broken, err] of [['status', undefined], ['rev-list', undefined], ['remove', 'locked']] as const) {
      const b = babysat()
      const { w } = world({ worktree: true })
      const failing = async (cwd: string, args: string[]) => (args.includes(broken) ? { ok: false, out: '', err: 'locked\n', exit: 128 } : git(cwd, args))
      const o = await cleaned(PR, b.path, { ...w, git: failing })
      assert.equal(o.kind, 'failed', broken)
      if (err) assert.equal(o.kind === 'failed' && o.err, err)
      assert.ok(existsSync(b.worktree) && hasBranch(b.clone, 'babysit-PR7'), broken)
      assert.notEqual(loadNotes(b.path).cleanup, 'removed')
    }
  })

  test('a babysit with no worktree of its own removes nothing', async () => {
    const b = babysat()
    setNotes(b.path, ['worktree='])
    const { w } = world({ worktree: true })
    assert.deepEqual(await cleaned(PR, b.path, w), { kind: 'none' })
    assert.ok(existsSync(b.worktree))
  })

  test('never touches the main checkout or a worktree babysit did not make', async () => {
    const b = babysat()
    const { w } = world({ worktree: true })
    setNotes(b.path, [`worktree=${b.clone}`])
    assert.deepEqual(await cleaned(PR, b.path, w), { kind: 'none' })
    const other = join(b.clone, '.claude', 'worktrees', 'babysit-7-x')
    sh(b.clone, 'worktree', 'add', '-q', '-b', 'mine', other, 'HEAD')
    setNotes(b.path, [`worktree=${other}`])
    assert.deepEqual(await cleaned(PR, b.path, w), { kind: 'none' })
    sh(b.clone, 'worktree', 'remove', b.worktree)
    sh(b.clone, 'worktree', 'add', '-q', '--detach', b.worktree, 'HEAD')
    setNotes(b.path, [`worktree=${b.worktree}`])
    assert.deepEqual(await cleaned(PR, b.path, w), { kind: 'none' })
    assert.ok(existsSync(b.clone) && existsSync(other) && existsSync(b.worktree))
  })

  test('one another agent uses, or that gets work while it goes, stays', async () => {
    const used = babysat('s1')
    const { w } = world({ worktree: true })
    const asked: string[][] = []
    assert.deepEqual(await cleaned(PR, used.path, { ...w, isUsed: (...who) => asked.push(who) > 0 }), { kind: 'none' })
    assert.deepEqual(asked, [[used.worktree, 's1']])
    assert.ok(existsSync(used.worktree) && hasBranch(used.clone, 'babysit-PR7'))
    const late = babysat()
    const { w: kept, notes } = world({ worktree: true })
    const writing: typeof git = (cwd, args) => {
      if (args.includes('move')) writeFileSync(join(late.worktree, 'late.txt'), 'late\n')
      return git(cwd, args)
    }
    assert.deepEqual(await cleaned(PR, late.path, { ...kept, git: writing }), { kind: 'kept', worktree: late.worktree, lost: ['1 uncommitted change'] })
    assert.ok(existsSync(join(late.worktree, 'late.txt')))
    assert.equal(notes.length, 1)
  })

  test('finds the notes of every session that babysat the PR', async () => {
    const b = babysat('s1')
    assert.deepEqual(babysitNotes(PR), [b.path])
    assert.equal(notesSession(b.path, PR), 's1')
  })
})

const agent = (id: string, state: Agent['state'] = 'idle'): Agent => ({ id, title: id, state, cwd: `/r/${id}`, branch: 'feat', monitors: [] }) as unknown as Agent
const apr = (number: number): AgentPr => ({ forge: 'gh', host: 'github.com', repo: 'u/app', number, url: `https://github.com/u/app/pull/${number}`, title: '', ref: `#${number}` })
const merged = (number: number): MergedPr => ({ ...PR, number, url: `https://github.com/u/app/pull/${number}` })

describe('sessions', () => {
  let file: string
  beforeEach(() => {
    file = join(root, `state-${++n}.json`)
  })

  function sessions(o: { on?: boolean; agents: Agent[]; prs: Record<string, number[]>; closable?: Record<string, Closable>; picks?: Record<string, boolean> }) {
    const closed: string[] = []
    const w: CleanupWorld = {
      ...world({ sessions: o.on ?? true }).w,
      agents: () => o.agents,
      prsOf: a => (o.prs[a.id] ?? []).map(apr),
      pickOf: id => o.picks?.[id],
      isOpeningPr: () => false,
      hasProposal: () => false,
      closable: a => o.closable?.[a.id] ?? 'yes',
      close: async a => {
        closed.push(a.id)
        return ok('closed')
      },
      babysitLive: () => false,
      file,
      now: () => 1000,
    }
    return { closed, w, c: mergeCleanup(w) }
  }

  test('an idle session whose only PR merged closes', async () => {
    const s = sessions({ agents: [agent('a'), agent('b')], prs: { a: [1], b: [2] } })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
    await s.c.tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('a session cleared while its close waited is closed once it is idle, also when its PR has left the list', async () => {
    const agents = [agent('a', 'working')]
    const s = sessions({ agents, prs: { a: [1] }, closable: { a: 'busy' } })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, [])
    agents[0] = { ...agent('cleared'), formerIds: ['a'] }
    await s.c.tick()
    assert.deepEqual(s.closed, ['cleared'])
  })

  test('an approval from before a /clear still holds its session open, and goes on with it once answered', async () => {
    let waiting: Proposal[] = [{ id: 'p', kind: 'jira', status: 'pending', title: 'p', at: 1, claude_session: 'a' }]
    const s = sessions({ agents: [{ ...agent('cleared'), formerIds: ['a'] }], prs: { cleared: [1] } })
    const c = mergeCleanup({ ...s.w, hasProposal: a => waiting.some(p => sessionOf(p, [a])) })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, [])
    waiting = []
    await c.tick()
    assert.deepEqual(s.closed, ['cleared'])
  })

  test('a session that still watches its PR after the merge stays open until that ends', async () => {
    const s = sessions({ agents: [agent('a')], prs: { a: [1] } })
    let isWatching = true
    const c = mergeCleanup({ ...s.w, babysitLive: () => isWatching })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, [])
    isWatching = false
    await c.tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('a session with a PR still to open stays open, and closes once that is over', async () => {
    const s = sessions({ agents: [agent('a')], prs: { a: [1] } })
    let isOpening = true
    const c = mergeCleanup({ ...s.w, isOpeningPr: a => a.id === 'a' && isOpening })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    await c.tick()
    assert.deepEqual(s.closed, [])
    isOpening = false
    await c.tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('a session with an unanswered approval stays open, also across a restart, and closes once it is settled', async () => {
    const prs: Record<string, number[]> = { a: [1] }
    const s = sessions({ agents: [agent('a')], prs })
    let isWaiting = true
    const w = { ...s.w, hasProposal: () => isWaiting }
    const c = mergeCleanup(w)
    await c.tick()
    prs.a = []
    await c.gone({ pr: merged(1), state: 'merged' })
    await c.tick()
    assert.deepEqual(s.closed, [])
    const again = mergeCleanup(w)
    await again.tick()
    assert.deepEqual(s.closed, [])
    isWaiting = false
    await again.tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('two PRs merged weeks apart both count, and a merge no session waits on is forgotten', async () => {
    const WEEK = 7 * 24 * 3600_000
    const prs: Record<string, number[]> = { a: [1, 2] }
    const s = sessions({ agents: [agent('a')], prs })
    let now = 1000
    const w = { ...s.w, now: () => now }
    const c = mergeCleanup(w)
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    await c.gone({ pr: merged(9), state: 'merged' })
    prs.a = [2]
    now += 2 * WEEK
    await c.tick()
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).merged), [merged(1).url])
    await mergeCleanup(w).gone({ pr: merged(2), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
  })

  test('with the setting off no session closes', async () => {
    const s = sessions({ on: false, agents: [agent('a')], prs: { a: [1] } })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    await s.c.tick()
    assert.deepEqual(s.closed, [])
  })

  test('a session the user keeps open stays open after its PR merged, also across a restart, and closes once they allow it', async () => {
    const picks: Record<string, boolean> = { a: false }
    const s = sessions({ agents: [agent('a'), agent('b')], prs: { a: [1], b: [1] }, picks })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, ['b'])
    const again = mergeCleanup({ ...s.w, agents: () => [agent('a')] })
    await again.tick()
    assert.deepEqual(s.closed, ['b'])
    picks.a = true
    await again.tick()
    assert.deepEqual(s.closed, ['b', 'a'])
  })

  test('a session kept open for its next PR closes once that one merged too', async () => {
    const picks: Record<string, boolean> = { a: false }
    const prs: Record<string, number[]> = { a: [1] }
    const s = sessions({ agents: [agent('a')], prs, picks })
    await s.c.tick()
    prs.a = []
    await s.c.gone({ pr: merged(1), state: 'merged' })
    prs.a = [2]
    await s.c.tick()
    picks.a = true
    await s.c.tick()
    assert.deepEqual(s.closed, [])
    await s.c.gone({ pr: merged(2), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
  })

  test('with the setting off only the session the user picked closes, and another on the same PR stays', async () => {
    const s = sessions({ on: false, agents: [agent('a'), agent('b')], prs: { a: [1], b: [1] }, picks: { a: true } })
    assert.equal(s.c.isWanted(), true)
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    await mergeCleanup({ ...s.w, agents: () => [agent('b')] }).tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('a merge no rule closes for still counts once the user picks the session', async () => {
    const picks: Record<string, boolean> = {}
    const s = sessions({ agents: [agent('a')], prs: { a: [1, 2] }, picks })
    const c = mergeCleanup({ ...s.w, settings: prefs({ closed: true }) })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    picks.a = true
    await c.tick()
    assert.deepEqual(s.closed, [])
    await c.gone({ pr: merged(2), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
  })

  test('a merge from before the setting was on never keeps a session open, even while another was picked', async () => {
    const prs: Record<string, number[]> = { a: [1], b: [9] }
    const s = sessions({ on: false, agents: [agent('a'), agent('b')], prs, picks: { b: true } })
    let isOn = false
    const c = mergeCleanup({ ...s.w, settings: () => prefs({ sessions: isOn })() })
    await c.tick()
    prs.a = []
    await c.gone({ pr: merged(1), state: 'merged' })
    isOn = true
    await c.tick()
    assert.deepEqual(s.closed, [])
    prs.a = [2]
    await c.tick()
    await c.gone({ pr: merged(2), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
  })

  test('with the setting off a picked session with two PRs closes once both merged, across a restart', async () => {
    const s = sessions({ on: false, agents: [agent('a')], prs: { a: [1, 2] }, picks: { a: true } })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, [])
    await mergeCleanup(s.w).gone({ pr: merged(2), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
  })

  test('a picked session whose PR was closed without merging stays open', async () => {
    const s = sessions({ on: false, agents: [agent('a')], prs: { a: [1] }, picks: { a: true } })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'closed' })
    assert.deepEqual(s.closed, [])
  })

  test('merges are followed only while a rule or a pick needs them', () => {
    assert.equal(sessions({ on: false, agents: [agent('a')], prs: {} }).c.isWanted(), false)
    assert.equal(sessions({ on: false, agents: [agent('a')], prs: {}, picks: { a: false, gone: true } }).c.isWanted(), false)
    assert.equal(sessions({ on: true, agents: [], prs: {} }).c.isWanted(), true)
  })

  test('a session with two PRs stays open until both merged, even after they leave the list', async () => {
    const prs: Record<string, number[]> = { a: [1, 2] }
    const s = sessions({ agents: [agent('a')], prs })
    await s.c.tick()
    prs.a = [2]
    await s.c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, [])
    prs.a = []
    await s.c.tick()
    assert.deepEqual(s.closed, [])
    await s.c.gone({ pr: merged(2), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
  })

  test('a PR closed without merging closes its session only with its own rule on', async () => {
    const off = sessions({ agents: [agent('a')], prs: { a: [1] } })
    await off.c.tick()
    await off.c.gone({ pr: merged(1), state: 'closed' })
    assert.deepEqual(off.closed, [])
    const on = sessions({ agents: [agent('a')], prs: { a: [1] } })
    const c = mergeCleanup({ ...on.w, settings: prefs({ closed: true }) })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'closed' })
    assert.deepEqual(on.closed, ['a'])
  })

  test('with one PR merged and one closed, the session closes only when both rules are on', async () => {
    for (const closed of [false, true]) {
      const s = sessions({ agents: [agent('a')], prs: { a: [1, 2] } })
      const c = mergeCleanup({ ...s.w, settings: prefs({ sessions: true, closed }) })
      await c.tick()
      await c.gone({ pr: merged(1), state: 'merged' })
      await c.gone({ pr: merged(2), state: 'closed' })
      assert.deepEqual(s.closed, closed ? ['a'] : [])
    }
  })

  for (const [state, left] of [['merged', { closed: true }], ['closed', { sessions: true }]] as const)
    test(`a close that waits stops when the rule for a ${state} PR goes off, and comes back with it`, async () => {
      const closable: Record<string, Closable> = { a: 'busy' }
      const s = sessions({ agents: [agent('a')], prs: { a: [1] }, closable })
      let now = prefs({ sessions: true, closed: true })
      const w = { ...s.w, settings: () => now() }
      const c = mergeCleanup(w)
      await c.tick()
      await c.gone({ pr: merged(1), state })
      now = prefs(left)
      closable.a = 'yes'
      await c.tick()
      await mergeCleanup(w).tick()
      assert.deepEqual(s.closed, [])
      now = prefs({ sessions: true, closed: true })
      await mergeCleanup(w).tick()
      assert.deepEqual(s.closed, ['a'])
    })

  test('a close that waits stops when its forge’s rule goes off, and still comes for a session the user picked', async () => {
    const closable: Record<string, Closable> = { a: 'busy' }
    const picks: Record<string, boolean> = {}
    const s = sessions({ agents: [agent('a')], prs: { a: [1] }, closable, picks })
    let isOn = true
    const c = mergeCleanup({ ...s.w, settings: () => ({ automations: rulesWith({ 'github-merged-session-close': { isOn }, 'gitlab-merged-session-close': { isOn: true } }) }) as unknown as Settings })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    isOn = false
    closable.a = 'yes'
    await c.tick()
    assert.deepEqual(s.closed, [])
    picks.a = true
    await c.tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('a merge an older version saved counts as merged', async () => {
    writeFileSync(file, JSON.stringify({ v: 2, matched: { a: [merged(1).url] }, merged: { [merged(1).url]: 900 }, unruled: {} }))
    const s = sessions({ agents: [agent('a')], prs: { a: [1] } })
    await mergeCleanup({ ...s.w, settings: prefs({ closed: true }) }).tick()
    assert.deepEqual(s.closed, [])
    await s.c.tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('a PR that was closed and opened again no longer counts as closed', async () => {
    const prs: Record<string, number[]> = {}
    const agents: Agent[] = []
    const s = sessions({ agents, prs })
    const c = mergeCleanup({ ...s.w, settings: prefs({ closed: true }) })
    await c.gone({ pr: merged(1), state: 'closed' })
    c.open([merged(1).url])
    agents.push(agent('a'))
    prs.a = [1]
    await c.tick()
    await c.tick()
    assert.deepEqual(s.closed, [])
    await c.gone({ pr: merged(1), state: 'closed' })
    assert.deepEqual(s.closed, ['a'])
  })

  test('a GitLab PR follows GitLab’s rules', async () => {
    const s = sessions({ agents: [agent('a')], prs: { a: [1] } })
    await s.c.tick()
    await s.c.gone({ pr: { ...merged(1), forge: 'gl' }, state: 'merged' })
    assert.deepEqual(s.closed, [])
  })

  test('a working session waits until it is idle', async () => {
    const closable: Record<string, Closable> = { a: 'busy' }
    const s = sessions({ agents: [agent('a', 'working')], prs: { a: [1] }, closable })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    await s.c.tick()
    assert.deepEqual(s.closed, [])
    closable.a = 'yes'
    await s.c.tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('a session that starts working while another one closes waits until it is idle, and then closes', async () => {
    const s = sessions({ agents: [agent('a'), agent('b')], prs: { a: [1], b: [1] } })
    let list = [agent('a'), agent('b')]
    const c = mergeCleanup({
      ...s.w,
      agents: () => list,
      closable: a => (a.state === 'working' ? 'busy' : 'yes'),
      close: async a => {
        list = [agent('b', a.id === 'a' ? 'working' : 'idle')]
        return s.w.close(a)
      },
    })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
    list = [agent('b')]
    await c.tick()
    assert.deepEqual(s.closed, ['a', 'b'])
  })

  test('matches an older version saved by branch name alone are not trusted', async () => {
    writeFileSync(file, JSON.stringify({ v: 1, matched: { a: [merged(1).url] }, merged: {} }))
    const s = sessions({ agents: [agent('a')], prs: { a: [] } })
    const c = mergeCleanup(s.w)
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, [])
  })

  test('the matches survive a restart', async () => {
    const prs: Record<string, number[]> = { a: [1] }
    const first = sessions({ agents: [agent('a')], prs })
    await first.c.tick()
    prs.a = []
    const again = mergeCleanup(first.w)
    await again.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(first.closed, ['a'])
  })

  test('a session missing from the list right after a restart still closes', async () => {
    const prs: Record<string, number[]> = { a: [1] }
    const first = sessions({ agents: [agent('a')], prs })
    await first.c.tick()
    prs.a = []
    const agents: Agent[] = []
    const again = sessions({ agents, prs })
    await again.c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(again.closed, [])
    agents.push(agent('a'))
    await again.c.tick()
    assert.deepEqual(again.closed, ['a'])
  })

  test('a session closed after its PR merged and restarted for another closes once that one merged too', async () => {
    const prs: Record<string, number[]> = { a: [1] }
    const s = sessions({ agents: [agent('a')], prs })
    await s.c.tick()
    await s.c.gone({ pr: merged(1), state: 'merged' })
    assert.deepEqual(s.closed, ['a'])
    await s.c.tick()
    prs.a = [1, 2]
    await s.c.tick()
    assert.deepEqual(s.closed, ['a'], 'its next PR is open')
    prs.a = []
    await s.c.gone({ pr: merged(2), state: 'merged' })
    assert.deepEqual(s.closed, ['a', 'a'])
  })

  test('a close that fails is tried again, each time after a longer wait, also after a restart', async () => {
    const prs: Record<string, number[]> = { a: [1] }
    const s = sessions({ agents: [agent('a')], prs })
    let now = 1000
    let isStuck = true
    const tries: number[] = []
    const w: CleanupWorld = { ...s.w, now: () => now, close: async a => (tries.push(now), isStuck ? bad('timed out') : s.w.close(a)) }
    const c = mergeCleanup(w)
    await c.tick()
    prs.a = []
    await c.gone({ pr: merged(1), state: 'merged' })
    for (let i = 0; i < 240; i++) {
      now += 60_000
      await c.tick()
    }
    assert.deepEqual(tries.map(at => (at - 1000) / 60_000), [0, 10, 30, 70, 150])
    isStuck = false
    await mergeCleanup(w).tick()
    assert.deepEqual(s.closed, ['a'])
  })

  test('with the clock set back an hour, a close that failed is still tried again', async () => {
    const s = sessions({ agents: [agent('a')], prs: { a: [1] } })
    let now = 10_000_000
    const answers = [bad('timed out'), ok('closed')]
    let tries = 0
    const c = mergeCleanup({ ...s.w, now: () => now, close: async () => answers[tries++] ?? ok('closed') })
    await c.tick()
    await c.gone({ pr: merged(1), state: 'merged' })
    now -= 3_600_000
    await c.tick()
    assert.equal(tries, 1)
    now += 10 * 60_000
    await c.tick()
    assert.equal(tries, 2)
  })

  test('a session gone for good is forgotten', async () => {
    const prs: Record<string, number[]> = { a: [1] }
    const agents = [agent('a')]
    const s = sessions({ agents, prs })
    let now = 1000
    const c = mergeCleanup({ ...s.w, now: () => now })
    await c.tick()
    prs.a = []
    agents.length = 0
    await c.tick()
    assert.match(readFileSync(file, 'utf8'), /pull\/1/)
    now += FORGET_SESSION_MS
    await c.tick()
    assert.doesNotMatch(readFileSync(file, 'utf8'), /pull\/1/)
  })

  test('a babysit still watching keeps its own worktree to clean', async () => {
    const b = babysat('live')
    const s = sessions({ agents: [], prs: {} })
    const w = { ...s.w, settings: prefs({ worktree: true }), babysitLive: () => true }
    await mergeCleanup(w).gone({ pr: PR, state: 'closed' })
    await mergeCleanup(w).gone({ pr: PR, state: 'merged' })
    assert.ok(existsSync(b.worktree))
    await mergeCleanup({ ...w, babysitLive: () => false }).gone({ pr: PR, state: 'closed' })
    assert.ok(existsSync(b.worktree), 'a PR closed without merging keeps it')
    await mergeCleanup({ ...w, babysitLive: () => false }).gone({ pr: PR, state: 'merged' })
    assert.ok(!existsSync(b.worktree))
  })
})
