import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { codeBuild, newBuildCheck } from './build.ts'

const root = mkdtempSync(join(tmpdir(), 'build-'))
after(() => rmSync(root, { recursive: true, force: true }))
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

test('the commit a checkout is on: a loose ref, a packed one, a detached head, a worktree', () => {
  const repo = join(root, 'repo')
  mkdirSync(join(repo, '.git', 'refs', 'heads'), { recursive: true })
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(repo, '.git', 'packed-refs'), `# pack-refs\n${A} refs/heads/main\n`)
  assert.equal(codeBuild(repo), A, 'packed')
  writeFileSync(join(repo, '.git', 'refs', 'heads', 'main'), `${B}\n`)
  assert.equal(codeBuild(repo), B, 'a loose ref wins')

  const wt = join(root, 'wt')
  const wtGit = join(repo, '.git', 'worktrees', 'wt')
  mkdirSync(wtGit, { recursive: true })
  mkdirSync(wt)
  writeFileSync(join(wt, '.git'), `gitdir: ${wtGit}\n`)
  writeFileSync(join(wtGit, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(wtGit, 'commondir'), '../..\n')
  assert.equal(codeBuild(wt), B, "a worktree's branch is the main checkout's")
  writeFileSync(join(wtGit, 'HEAD'), `${A}\n`)
  assert.equal(codeBuild(wt), '', 'detached: no branch to follow')

  mkdirSync(join(repo, '.git', 'rebase-merge'))
  assert.equal(codeBuild(repo), '')
  rmSync(join(repo, '.git', 'rebase-merge'), { recursive: true })
  assert.equal(codeBuild(repo), B)

  assert.equal(codeBuild(join(root, 'none')), '', 'no checkout')
})

test('a new build is told once, when the commit moved, and never without one', () => {
  let now = A
  const said: string[][] = []
  const check = newBuildCheck((from, to) => said.push([from, to]), () => now)
  check()
  assert.deepEqual(said, [])
  now = B
  check()
  check()
  assert.deepEqual(said, [[A, B]])
  now = ''
  let isTold = false
  const none = newBuildCheck(() => void (isTold = true), () => now)
  now = B
  none()
  assert.equal(isTold, false)
})

test('a new build that could not be told is told again at the next check', () => {
  let now = A
  let tries = 0
  const check = newBuildCheck(() => {
    if (++tries === 1) throw new Error('ENOSPC')
  }, () => now)
  now = B
  assert.throws(check, /ENOSPC/)
  check()
  check()
  assert.equal(tries, 2)
})

test('a release follows the current link: it moves when an update or dominus use moves it', async () => {
  const { releaseBuild, installBuild } = await import('./build.ts')
  const { symlinkSync, renameSync } = await import('node:fs')
  const install = join(root, 'install')
  for (const v of ['2.1.0', '2.2.0']) mkdirSync(join(install, 'versions', v), { recursive: true })
  symlinkSync(join('versions', '2.1.0'), join(install, 'current'))
  const repo = join(install, 'versions', '2.1.0')
  assert.equal(releaseBuild(repo), join(install, 'versions', '2.1.0'))
  assert.equal(installBuild(repo), join(install, 'versions', '2.1.0'))
  symlinkSync(join('versions', '2.2.0'), join(install, 'current.new'))
  renameSync(join(install, 'current.new'), join(install, 'current'))
  assert.equal(releaseBuild(repo), join(install, 'versions', '2.2.0'))
  assert.equal(releaseBuild(join(root, 'repo')), '', 'a checkout follows its commit instead')
})
