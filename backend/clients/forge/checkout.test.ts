import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { findCheckouts, gitConfigOf, remoteKey, remotesIn, repoKey, repoRootOf } from './checkout.ts'
import { CLONE_URL } from '../../../tests/fixtures/names.ts'
import { reposUnder } from '../../core/repos.ts'

test('a remote’s address as host/path, whatever form it’s in', () => {
  assert.equal(remoteKey('git@github.com:JD/Dot-Demo.git'), 'github.com/jd/dot-demo')
  assert.equal(remoteKey('https://github.com/jd/dot-demo'), 'github.com/jd/dot-demo')
  assert.equal(remoteKey('https://oauth2@gitlab.example.com:8443/platform/api.git/'), 'gitlab.example.com/platform/api')
  assert.equal(remoteKey('ssh://git@gitlab.example.com:2222/platform/sub/api.git'), 'gitlab.example.com/platform/sub/api')
  assert.equal(remoteKey('/srv/git/local.git'), null)
  assert.equal(repoKey('gitlab.example.com:8443', 'Platform/API'), 'gitlab.example.com/platform/api')
})

test('every remote in a git config', () => {
  const config = '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:jd/a.git\n\tfetch = +refs/heads/*\n[remote "up"]\n  url = https://github.com/up/a\n'
  assert.deepEqual(remotesIn(config), ['git@github.com:jd/a.git', 'https://github.com/up/a'])
})

function tree() {
  const home = mkdtempSync(join(tmpdir(), 'checkout-'))
  const repo = (path: string, url: string) => {
    mkdirSync(join(home, path, '.git'), { recursive: true })
    writeFileSync(join(home, path, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`)
  }
  repo('projects/platform-api', 'git@gitlab.example.com:platform/api.git')
  repo('projects/personal/dot-demo', 'https://github.com/jd/dot-demo.git')
  repo('elsewhere/dot-demo-copy', 'git@github.com:jd/dot-demo.git')
  repo('elsewhere/gizmo', CLONE_URL)
  const wt = join(home, 'projects/platform-api/.claude/worktrees/babysit-512')
  mkdirSync(join(home, 'projects/platform-api/.git/worktrees/babysit-512'), { recursive: true })
  writeFileSync(join(home, 'projects/platform-api/.git/worktrees/babysit-512/commondir'), '../..\n')
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, '.git'), `gitdir: ${join(home, 'projects/platform-api/.git/worktrees/babysit-512')}\n`)
  mkdirSync(join(home, 'projects/notes/a/b/c/d'), { recursive: true })
  return { home, wt }
}

test('a worktree reads its main repo’s config, and counts as that repo', () => {
  const { home, wt } = tree()
  try {
    assert.equal(gitConfigOf(wt), join(home, 'projects/platform-api/.git/config'))
    assert.equal(repoRootOf(join(wt, 'src')), join(home, 'projects/platform-api'))
    const nested = join(home, 'projects/platform-api/.claude/worktrees/feature/ENG-1')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, '.git'), 'gitdir: x\n')
    assert.equal(repoRootOf(nested), join(home, 'projects/platform-api'))
    assert.equal(repoRootOf(home), null)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the clones: the known ones first, then those under ~/projects and beside the known ones', () => {
  const { home, wt } = tree()
  try {
    assert.deepEqual(reposUnder(join(home, 'projects')).sort(), [join(home, 'projects/personal/dot-demo'), join(home, 'projects/platform-api')])
    const map = findCheckouts([join(home, 'elsewhere/dot-demo-copy'), wt], home)
    assert.equal(map.get('github.com/jd/dot-demo'), join(home, 'elsewhere/dot-demo-copy'), 'a known clone wins')
    assert.equal(map.get('gitlab.example.com/platform/api'), join(home, 'projects/platform-api'))
    assert.equal(map.get('github.com/jd/gizmo'), join(home, 'elsewhere/gizmo'), 'beside a known clone')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
