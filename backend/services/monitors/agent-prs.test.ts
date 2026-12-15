import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { checkoutRemotes, prRef, prsOfAgent, withOpened } from './agent-prs.ts'
import type { HostResult, Pr } from './forge.ts'

const home = mkdtempSync(join(tmpdir(), 'agent-prs-'))
after(() => rmSync(home, { recursive: true, force: true }))

const pr = (forge: 'gh' | 'gl', host: string, repo: string, number: number, head: string): Pr =>
  ({ forge, host, repo, number, head, url: `https://${host}/${repo}/${forge === 'gl' ? '-/merge_requests' : 'pull'}/${number}`, title: `t${number}` }) as Pr

const hosts: HostResult[] = [
  { forge: 'gh', host: 'github.com', me: 'jl', at: 1, ms: 1, ok: true, prs: [pr('gh', 'github.com', 'jl/app', 12, 'TB-1-fix'), pr('gh', 'github.com', 'jl/other', 13, 'TB-1-fix'), pr('gh', 'github.com', 'jl/app', 9, 'TB-1-fix')] },
  { forge: 'gl', host: 'gitlab.example.com', me: 'jl', at: 1, ms: 1, ok: true, prs: [pr('gl', 'gitlab.example.com', 'platform/api', 45, 'TB-2-feat')] },
]

const remotesFor = (keys: Record<string, string[]>) => (cwd: string) => new Set(keys[cwd] ?? [])

test('a GitHub PR matches when its repo is a remote of the checkout and its head is the branch', () => {
  const remotes = remotesFor({ '/r/app': ['github.com/jl/app'] })
  const got = prsOfAgent({ cwd: '/r/app', branch: 'TB-1-fix' }, hosts, remotes)
  assert.deepEqual(
    got.map(p => [p.ref, p.repo]),
    [
      ['#9', 'jl/app'],
      ['#12', 'jl/app'],
    ],
  )
  assert.equal(got[0].url, 'https://github.com/jl/app/pull/9')
})

test('a GitLab MR matches and is named with a !', () => {
  const got = prsOfAgent({ cwd: '/r/api', branch: 'TB-2-feat' }, hosts, remotesFor({ '/r/api': ['gitlab.example.com/platform/api'] }))
  assert.deepEqual(
    got.map(p => p.ref),
    ['!45'],
  )
  assert.equal(prRef('gh', 3), '#3')
})

test('no PR for a branch without one, a detached checkout, or a checkout with no remotes', () => {
  const remotes = remotesFor({ '/r/app': ['github.com/jl/app'] })
  assert.deepEqual(prsOfAgent({ cwd: '/r/app', branch: 'main' }, hosts, remotes), [])
  assert.deepEqual(prsOfAgent({ cwd: '/r/app', branch: '' }, hosts, remotes), [])
  assert.deepEqual(prsOfAgent({ cwd: '/r/none', branch: 'TB-1-fix' }, hosts, remotes), [])
})

test('a PR on a same-named branch in another repo does not match', () => {
  const got = prsOfAgent({ cwd: '/r/app', branch: 'TB-1-fix' }, hosts, remotesFor({ '/r/app': ['github.com/jl/app'] }))
  assert.ok(!got.some(p => p.repo === 'jl/other'))
})

test('a PR listed twice shows once', () => {
  const twice = [...hosts, { ...hosts[0], prs: [hosts[0].prs[0]] }]
  assert.equal(prsOfAgent({ cwd: '/r/app', branch: 'TB-1-fix' }, twice, remotesFor({ '/r/app': ['github.com/jl/app'] })).length, 2)
})

test("a worktree's remotes are its repo's, and a changed config is read again", () => {
  const repo = join(home, 'app')
  mkdirSync(join(repo, '.git', 'worktrees', 'TB-1-fix'), { recursive: true })
  const config = join(repo, '.git', 'config')
  writeFileSync(config, '[remote "origin"]\n\turl = git@github.com:JL/App.git\n')
  writeFileSync(join(repo, '.git', 'worktrees', 'TB-1-fix', 'commondir'), '../..\n')
  const wt = join(repo, '.claude', 'worktrees', 'TB-1-fix')
  const outside = join(home, 'app-wt')
  mkdirSync(join(wt, 'src'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'TB-1-fix')}\n`)
  writeFileSync(join(outside, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'TB-1-fix')}\n`)
  const remotes = checkoutRemotes()
  assert.deepEqual([...remotes(repo)], ['github.com/jl/app'])
  assert.deepEqual([...remotes(join(wt, 'src'))], ['github.com/jl/app'])
  assert.deepEqual([...remotes(outside)], ['github.com/jl/app'])
  assert.deepEqual(
    prsOfAgent({ cwd: join(wt, 'src'), branch: 'TB-1-fix' }, hosts, remotes).map(p => p.ref),
    ['#9', '#12'],
  )
  writeFileSync(config, '[remote "origin"]\n\turl = git@github.com:jl/other.git\n')
  utimesSync(config, new Date(), new Date(Date.now() + 5000))
  assert.deepEqual([...remotes(repo)], ['github.com/jl/other'])
  assert.deepEqual([...remotes(join(home, 'not-a-repo'))], [])
})

test('PRs a session opened in other repos join those on its branch, once each, while they are open', () => {
  const onBranch = prsOfAgent({ cwd: '/r/app', branch: 'TB-1-fix' }, hosts, remotesFor({ '/r/app': ['github.com/jl/app'] }))
  const opened = ['https://github.com/jl/app/pull/12/', 'https://gitlab.example.com/platform/api/-/merge_requests/45', 'https://github.com/jl/app/pull/1']
  assert.deepEqual(
    withOpened(onBranch, opened, hosts).map(p => [p.ref, p.repo]),
    [
      ['#9', 'jl/app'],
      ['#12', 'jl/app'],
      ['!45', 'platform/api'],
    ],
  )
  assert.deepEqual(withOpened([], [], hosts), [])
})
