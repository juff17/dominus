import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { checkoutRemotes, prsOfAgent, withOpened } from './agent-prs.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import { APP_PROJECT, GITLAB_HOST, LOGIN, mrUrl, pullUrl, TEAM_PROJECT } from '../../../tests/fixtures/names.ts'

const home = mkdtempSync(join(tmpdir(), 'agent-prs-'))
after(() => rmSync(home, { recursive: true, force: true }))

const pr = (forge: 'gh' | 'gl', host: string, repo: string, number: number, head: string): Pr =>
  ({ forge, host, repo, number, head, url: `https://${host}/${repo}/${forge === 'gl' ? '-/merge_requests' : 'pull'}/${number}`, title: `t${number}` }) as Pr

const hosts: HostResult[] = [
  { forge: 'gh', host: 'github.com', me: LOGIN, at: 1, ms: 1, ok: true, prs: [pr('gh', 'github.com', APP_PROJECT, 12, 'AB-1-fix'), pr('gh', 'github.com', 'jd/other', 13, 'AB-1-fix'), pr('gh', 'github.com', APP_PROJECT, 9, 'AB-1-fix')] },
  { forge: 'gl', host: GITLAB_HOST, me: LOGIN, at: 1, ms: 1, ok: true, prs: [pr('gl', GITLAB_HOST, TEAM_PROJECT, 45, 'AB-2-feat')] },
]

const remotesFor = (keys: Record<string, string[]>) => (cwd: string) => new Set(keys[cwd] ?? [])

test('a GitHub PR matches when its repo is a remote of the checkout and its head is the branch', () => {
  const remotes = remotesFor({ '/r/app': ['github.com/jd/app'] })
  const got = prsOfAgent({ cwd: '/r/app', branch: 'AB-1-fix' }, hosts, remotes)
  assert.deepEqual(
    got.map(p => [p.ref, p.repo]),
    [
      ['#9', APP_PROJECT],
      ['#12', APP_PROJECT],
    ],
  )
  assert.equal(got[0].url, pullUrl(9, APP_PROJECT))
})

test('a GitLab PR matches and is named with a !', () => {
  const got = prsOfAgent({ cwd: '/r/api', branch: 'AB-2-feat' }, hosts, remotesFor({ '/r/api': ['gitlab.example.com/platform/api'] }))
  assert.deepEqual(
    got.map(p => p.ref),
    ['!45'],
  )
})

test('no PR for a branch without one, a detached checkout, or a checkout with no remotes', () => {
  const remotes = remotesFor({ '/r/app': ['github.com/jd/app'] })
  assert.deepEqual(prsOfAgent({ cwd: '/r/app', branch: 'main' }, hosts, remotes), [])
  assert.deepEqual(prsOfAgent({ cwd: '/r/app', branch: '' }, hosts, remotes), [])
  assert.deepEqual(prsOfAgent({ cwd: '/r/none', branch: 'AB-1-fix' }, hosts, remotes), [])
})

test('a PR that doesn’t count is left out', () => {
  const got = prsOfAgent({ cwd: '/r/app', branch: 'AB-1-fix' }, hosts, remotesFor({ '/r/app': ['github.com/jd/app'] }), p => p.number === 9)
  assert.deepEqual(got.map(p => p.ref), ['#9'])
})

test('a PR on a same-named branch in another repo does not match', () => {
  const got = prsOfAgent({ cwd: '/r/app', branch: 'AB-1-fix' }, hosts, remotesFor({ '/r/app': ['github.com/jd/app'] }))
  assert.ok(!got.some(p => p.repo === 'jd/other'))
})

test('a PR listed twice shows once', () => {
  const twice = [...hosts, { ...hosts[0], prs: [hosts[0].prs[0]] }]
  assert.equal(prsOfAgent({ cwd: '/r/app', branch: 'AB-1-fix' }, twice, remotesFor({ '/r/app': ['github.com/jd/app'] })).length, 2)
})

test("a worktree's remotes are its repo's, and a changed config is read again", () => {
  const repo = join(home, 'app')
  mkdirSync(join(repo, '.git', 'worktrees', 'AB-1-fix'), { recursive: true })
  const config = join(repo, '.git', 'config')
  writeFileSync(config, '[remote "origin"]\n\turl = git@github.com:JD/App.git\n')
  writeFileSync(join(repo, '.git', 'worktrees', 'AB-1-fix', 'commondir'), '../..\n')
  const wt = join(repo, '.claude', 'worktrees', 'AB-1-fix')
  const outside = join(home, 'app-wt')
  mkdirSync(join(wt, 'src'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'AB-1-fix')}\n`)
  writeFileSync(join(outside, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'AB-1-fix')}\n`)
  const remotes = checkoutRemotes()
  assert.deepEqual([...remotes(repo)], ['github.com/jd/app'])
  assert.deepEqual([...remotes(join(wt, 'src'))], ['github.com/jd/app'])
  assert.deepEqual([...remotes(outside)], ['github.com/jd/app'])
  assert.deepEqual(
    prsOfAgent({ cwd: join(wt, 'src'), branch: 'AB-1-fix' }, hosts, remotes).map(p => p.ref),
    ['#9', '#12'],
  )
  writeFileSync(config, '[remote "origin"]\n\turl = git@github.com:jd/other.git\n')
  utimesSync(config, new Date(), new Date(Date.now() + 5000))
  assert.deepEqual([...remotes(repo)], ['github.com/jd/other'])
  assert.deepEqual([...remotes(join(home, 'not-a-repo'))], [])
})

test('PRs a session opened in other repos join those on its branch, once each, while they are open', () => {
  const onBranch = prsOfAgent({ cwd: '/r/app', branch: 'AB-1-fix' }, hosts, remotesFor({ '/r/app': ['github.com/jd/app'] }))
  const opened = ['https://github.com/jd/app/pull/12/', mrUrl(45, TEAM_PROJECT, GITLAB_HOST), pullUrl(1, APP_PROJECT)]
  assert.deepEqual(
    withOpened(onBranch, opened, hosts).map(p => [p.ref, p.repo]),
    [
      ['#9', APP_PROJECT],
      ['#12', APP_PROJECT],
      ['!45', TEAM_PROJECT],
    ],
  )
  assert.deepEqual(withOpened([], [], hosts), [])
})
