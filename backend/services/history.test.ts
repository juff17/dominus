import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Past } from '../agents/history.ts'
import type { BgChild } from '../agents/launch.ts'
import { run } from '../core/proc.ts'
import { reopen, reopenRefusal, reopenSpec } from './history.ts'

const log = { info: () => {}, warn: () => {}, error: () => {} }
const slug = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')
const VALUES = { 'newAgent.task.model': 'opus', 'newAgent.task.mode': 'auto', 'newAgent.task.effort': 'high', 'sandbox.mode': 'off' }

const past = (p: Partial<Past>): Past => ({ id: 'sess-1', jobId: 'job-1', title: 'Retry payouts', repo: 'payments', worktree: '', branch: '', ticket: '', cwd: '/r/payments', prompt: '', startedAt: 1, endedAt: 2, how: 'finished', hasFolder: true, ...p })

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
  assert.deepEqual(spec, { kind: 'task', cwd: '/r/payments', resume: 'sess-1', name: 'Retry payouts', model: 'opus', mode: 'auto', effort: 'high', sandbox: false })
})

test('Reopen runs claude --bg --resume with the session id in its own folder', async () => {
  const s = spawner()
  const r = await reopen({ run, spawn: s.spawn, claude: '/bin/claude', claudeDir: '/c', log, values: () => VALUES }, past({}), 'same')
  assert.equal(r.isOk, true, r.message)
  assert.equal(r.data?.jobId, 'job-9')
  assert.equal(s.calls.length, 1)
  assert.equal(s.calls[0]?.cwd, '/r/payments')
  assert.deepEqual(s.calls[0]?.args.slice(0, 3), ['--bg', '--resume', 'sess-1'])
  assert.ok(s.calls[0]?.args.includes('--settings'))
  assert.ok(s.calls[0]?.args.includes('--append-system-prompt'), 'a reopened session knows Dominus started it')
})

test('Reopen with its folder gone starts nothing and says why', async () => {
  const s = spawner()
  const r = await reopen({ run, spawn: s.spawn, claude: '/bin/claude', claudeDir: '/c', log, values: () => VALUES }, past({ hasFolder: false }), 'same')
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
  const r = await reopen({ run, spawn: s.spawn, claude: '/bin/claude', claudeDir, log, values: () => VALUES, fetchFirst: () => false }, past({ cwd: wt, worktree: 'fix', branch: 'worktree-fix' }), 'new')
  const next = join(repo, '.claude', 'worktrees', 'fix-2')
  assert.equal(r.isOk, true, r.message)
  assert.equal(s.calls[0]?.cwd, next)
  assert.ok(existsSync(join(claudeDir, 'projects', slug(next), 'sess-1.jsonl')))
})
