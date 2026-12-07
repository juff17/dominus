import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { codeBuild, onNewBuild } from './build.ts'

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

  // A rebase under way: the tree is half done, so nothing follows it.
  mkdirSync(join(repo, '.git', 'rebase-merge'))
  assert.equal(codeBuild(repo), '')
  rmSync(join(repo, '.git', 'rebase-merge'), { recursive: true })
  assert.equal(codeBuild(repo), B)

  assert.equal(codeBuild(join(root, 'none')), '', 'no checkout')
})

test('onNewBuild says once that the commit moved, and never without one', async () => {
  let now = A
  const said: string[][] = []
  onNewBuild((from, to) => said.push([from, to]), 5, () => now)
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(said, [])
  now = B
  await new Promise(r => setTimeout(r, 30))
  assert.deepEqual(said, [[A, B]])
  let none = false
  onNewBuild(() => void (none = true), 5, () => '')
  await new Promise(r => setTimeout(r, 20))
  assert.equal(none, false)
})
