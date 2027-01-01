import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Past } from '../../agents/history.ts'
import type { CoderId } from '../../agents/coders/coder.ts'
import type { BgChild, LaunchPlan } from '../../agents/launch.ts'
import { type Start, starter } from '../../agents/start.ts'
import { set } from '../../settings/settings.ts'
import { run } from '../../core/proc.ts'
import { reopen, reopenRefusal, reopenSpec } from './history.ts'

const log = { info: () => {}, warn: () => {}, error: () => {} }
const slug = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')
const VALUES = { 'newAgent.task.model': 'opus', 'newAgent.task.mode': 'auto', 'newAgent.task.effort': 'high' }

const past = (p: Partial<Past>): Past => ({ id: 'sess-1', jobId: 'job-1', title: 'Retry payouts', repo: 'payments', worktree: '', branch: '', ticket: '', cwd: '/r/payments', prompt: '', startedAt: 1, endedAt: 2, how: 'finished', kind: 'agent', role: null, hasFolder: true, ...p })

type Spawned = { cmd: string; args: string[]; cwd: string }
function spawner(out = 'backgrounded · job-9\n') {
  const calls: Spawned[] = []
  const spawn = (cmd: string, args: string[], opts: { cwd: string }): BgChild => {
    calls.push({ cmd, args, cwd: opts.cwd })
    let onData: (chunk: string) => void = () => {}
    let onClose: (code: number) => void = () => {}
    const child: BgChild = {
      stdout: { on: (_e, l) => { onData = l } },
      stderr: { on: () => {} },
      on: ((e: string, l: (x: number) => void) => {
        if (e === 'close') onClose = l
      }) as BgChild['on'],
      unref: () => {
        setImmediate(() => {
          onData(out)
          onClose(0)
        })
      },
    }
    return child
  }
  return { calls, spawn }
}

test('Reopen is refused when the folder is gone; Reopen in new worktree when it never ran in one or its repo is gone', () => {
  assert.equal(reopenRefusal(past({ hasFolder: true }), 'same'), null)
  assert.equal(reopenRefusal(past({ hasFolder: false }), 'same')?.code, 'folder-gone')
  assert.equal(reopenRefusal(past({ cwd: '/r/payments' }), 'new')?.code, 'no-worktree')
  assert.equal(reopenRefusal(past({ cwd: '/nowhere/repo/.claude/worktrees/x' }), 'new')?.code, 'repo-gone')
})

test('a reopened agent resumes the same session with the shared settings a new task gets', () => {
  const spec = reopenSpec(past({}), '/r/payments', VALUES)
  assert.deepEqual(spec, { kind: 'task', cwd: '/r/payments', coder: 'claude', resume: 'sess-1', name: 'Retry payouts', model: 'opus', mode: 'auto', effort: 'high', label: null })
})

test('a reopened agent runs in the coding agent it ran in while Settings names the other, and a record with none in Claude Code', async t => {
  const root = mkdtempSync(join(tmpdir(), 'reopen-coder-'))
  const was = process.env.AGENT_HUB_SETTINGS
  process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
  t.after(() => {
    if (was === undefined) delete process.env.AGENT_HUB_SETTINGS
    else process.env.AGENT_HUB_SETTINGS = was
    rmSync(root, { recursive: true, force: true })
  })
  const reopened = async (p: Partial<Past>, inSettings: CoderId): Promise<LaunchPlan> => {
    set('general.coder', inSettings)
    const plans: LaunchPlan[] = []
    const start: Start = async plan => (plans.push(plan), { err: '', ran: true, out: '', name: plan.name, jobId: 'job-9' })
    const r = await reopen({ run, start, claudeDir: '/c', log }, past(p), 'same')
    assert.equal(r.isOk, true, r.message)
    assert.equal(plans.length, 1)
    return plans[0]
  }
  const claude = await reopened({}, 'antigravity')
  assert.deepEqual([claude.coder, ...claude.argv.slice(0, 4)], ['claude', 'claude', '--bg', '--resume', 'sess-1'])
  const agy = await reopened({ coder: 'antigravity' }, 'claude')
  assert.deepEqual([agy.coder, agy.argv[0], agy.argv[agy.argv.indexOf('--conversation') + 1]], ['antigravity', 'agy', 'sess-1'])
})

test('Reopen runs claude --bg --resume with the session id in its own folder', async () => {
  const s = spawner()
  const r = await reopen({ run, start: starter({ spawn: s.spawn, claude: '/bin/claude', log }), claudeDir: '/c', log, values: () => VALUES }, past({}), 'same')
  assert.equal(r.isOk, true, r.message)
  assert.equal(r.data?.jobId, 'job-9')
  assert.equal(s.calls.length, 1)
  assert.equal(s.calls[0]?.cwd, '/r/payments')
  assert.deepEqual(s.calls[0]?.args.slice(0, 3), ['--bg', '--resume', 'sess-1'])
  assert.ok(s.calls[0]?.args.includes('--settings'))
  assert.ok(s.calls[0]?.args.includes('--append-system-prompt'), 'a reopened session knows Dominus started it')
})

test('a reopened ticket session gets its own role’s rules and guard, and another keeps New agent’s', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'reopen-role-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'projects', slug('/r/payments'))
  mkdirSync(dir, { recursive: true })
  const reopened = async (said: string) => {
    writeFileSync(join(dir, 'sess-1.jsonl'), `${JSON.stringify({ type: 'user', message: { role: 'user', content: said } })}\n`)
    const s = spawner()
    await reopen({ run, start: starter({ spawn: s.spawn, claude: '/bin/claude', log }), claudeDir: root, log, values: () => VALUES }, past({}), 'same')
    const args = s.calls[0]?.args ?? []
    return { rules: args[args.indexOf('--append-system-prompt') + 1], env: JSON.parse(args[args.indexOf('--settings') + 1]).env }
  }
  const reviewer = await reopened('<command-name>/my-own:qa</command-name>\n<command-args>https://x/browse/A-1 --test-only --fix\nTicket: A-1 (jira)\nRole: reviewer</command-args>')
  assert.match(reviewer.rules, /You are the ticket's reviewer/)
  assert.deepEqual([reviewer.env.DOMINUS_TICKET_ROLE, reviewer.env.DOMINUS_TICKET, reviewer.env.DOMINUS_ROLE], ['review', 'A-1', 'reviewer'])
  const task = await reopened('fix the page')
  assert.doesNotMatch(task.rules, /the ticket's/)
  assert.equal(task.env?.DOMINUS_TICKET_ROLE, undefined)
  assert.equal(task.env?.DOMINUS_ROLE, undefined, 'a session nobody gave a role keeps none')
})

test('a reopened session keeps the role it was started with', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'reopen-label-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'projects', slug('/r/payments'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'sess-1.jsonl'), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'tidy the docs' } })}\n`)
  const s = spawner()
  await reopen({ run, start: starter({ spawn: s.spawn, claude: '/bin/claude', log }), claudeDir: root, log, values: () => VALUES }, past({ role: 'todo' }), 'same')
  const args = s.calls[0]?.args ?? []
  assert.equal(JSON.parse(args[args.indexOf('--settings') + 1]).env.DOMINUS_ROLE, 'todo')
})

test('Reopen with its folder gone starts nothing and says why', async () => {
  const s = spawner()
  const r = await reopen({ run, start: starter({ spawn: s.spawn, claude: '/bin/claude', log }), claudeDir: '/c', log, values: () => VALUES }, past({ hasFolder: false }), 'same')
  assert.deepEqual([r.isOk, r.code, s.calls.length], [false, 'folder-gone', 0])
})

test('Reopen in new worktree beside a live one carries the transcript over so the session resumes there', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'reopen-test-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const git = async (cwd: string, ...args: string[]) => assert.ok((await run(['git', '-C', cwd, ...args])).ok)
  await git(repo, 'init', '-q', '-b', 'main')
  await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first')
  const wt = join(repo, '.claude', 'worktrees', 'fix')
  await git(repo, 'worktree', 'add', '-q', '-b', 'worktree-fix', wt)
  const claudeDir = join(root, 'claude')
  mkdirSync(join(claudeDir, 'projects', slug(wt)), { recursive: true })
  writeFileSync(join(claudeDir, 'projects', slug(wt), 'sess-1.jsonl'), '{}\n')
  const s = spawner()
  const r = await reopen({ run, start: starter({ spawn: s.spawn, claude: '/bin/claude', log }), claudeDir, log, values: () => VALUES, fetchFirst: () => false }, past({ cwd: wt, worktree: 'fix', branch: 'worktree-fix' }), 'new')
  const next = join(repo, '.claude', 'worktrees', 'fix-2')
  assert.equal(r.isOk, true, r.message)
  assert.equal(s.calls[0]?.cwd, next)
  assert.ok(existsSync(join(claudeDir, 'projects', slug(next), 'sess-1.jsonl')))
})
