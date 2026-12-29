import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { ChangesError, changesOf, fileDiffOf, newFileDiff } from './changes.ts'
import { type Git, gitAsync } from './diff.ts'

const dirs: string[] = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'changes-'))
  dirs.push(dir)
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  git('switch', '-qc', 'feature')
  writeFileSync(join(dir, 'a.txt'), 'one\n2\nthree\n')
  git('commit', '-qam', 'Number two')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'b.txt'), 'b\n')
  git('add', '.')
  git('commit', '-qm', 'Add b')
  writeFileSync(join(dir, 'src', 'b.txt'), 'b\nmore\n')
  writeFileSync(join(dir, 'new.txt'), 'x\ny')
  symlinkSync('/etc/passwd', join(dir, 'link'))
  return { dir, git }
}

test('the branch base lists everything since main, committed or not, new files too', async () => {
  const { dir } = repo()
  const c = await changesOf(gitAsync, join(dir, 'src'))
  assert.equal(c.base, 'branch')
  assert.equal(c.branch, 'feature')
  assert.equal(c.main, 'main')
  assert.deepEqual(
    c.files.map(f => [f.path, f.status, f.add, f.del]),
    [
      ['a.txt', 'M', 1, 1],
      ['link', 'A', 1, 0],
      ['new.txt', 'A', 2, 0],
      ['src/b.txt', 'A', 2, 0],
    ],
  )
  assert.deepEqual(c.counts, { work: 3, branch: 4 })
  assert.deepEqual(
    c.commits.map(x => x.subject),
    ['Add b', 'Number two'],
  )
})

test("a sandbox's empty stand-in for an ignored folder isn't a new file", async () => {
  const { dir } = repo()
  writeFileSync(join(dir, '.gitignore'), '.idea/\n')
  writeFileSync(join(dir, '.idea'), '')
  mkdirSync(join(dir, '.claude'))
  writeFileSync(join(dir, '.claude', 'skills'), '')
  writeFileSync(join(dir, 'empty.txt'), '')
  writeFileSync(join(dir, '.git', 'info', 'exclude'), '.claude/skills/\n')
  const c = await changesOf(gitAsync, dir, { base: 'work' })
  assert.deepEqual(
    c.files.map(f => f.path),
    ['.gitignore', 'empty.txt', 'link', 'new.txt', 'src/b.txt'],
  )
  assert.equal(c.counts.work, 5)
  assert.equal((await fileDiffOf(gitAsync, dir, '.idea', { base: 'work' })).diff, '')
})

test('the uncommitted base and one commit each list their own files', async () => {
  const { dir, git } = repo()
  const work = await changesOf(gitAsync, dir, { base: 'work' })
  assert.deepEqual(
    work.files.map(f => [f.path, f.status]),
    [
      ['link', 'A'],
      ['new.txt', 'A'],
      ['src/b.txt', 'M'],
    ],
  )
  const sha = git('rev-parse', '--short', 'HEAD~1')
  const one = await changesOf(gitAsync, dir, { base: sha })
  assert.deepEqual(
    one.files.map(f => f.path),
    ['a.txt'],
  )
  const first = git('rev-list', '--max-parents=0', 'HEAD')
  const root = await changesOf(gitAsync, dir, { base: first })
  assert.deepEqual(
    root.files.map(f => [f.path, f.status]),
    [['a.txt', 'A']],
    'a root commit compares from nothing',
  )
})

test("one file's diff: tracked, a new file, a link's target, and none for a path the base doesn't list", async () => {
  const { dir } = repo()
  const a = await fileDiffOf(gitAsync, dir, 'a.txt', { base: 'branch' })
  assert.match(a.diff, /^-two$/m)
  assert.match(a.diff, /^\+2$/m)
  const full = await fileDiffOf(gitAsync, dir, 'a.txt', { base: 'branch', full: true })
  assert.match(full.diff, /^@@ -1,3 \+1,3 @@/m)
  const added = await fileDiffOf(gitAsync, dir, 'new.txt', { base: 'work' })
  assert.match(added.diff, /@@ -0,0 \+1,2 @@\n\+x\n\+y\n\\ No newline at end of file/)
  const link = await fileDiffOf(gitAsync, dir, 'link', { base: 'work' })
  assert.match(link.diff, /^\+\/etc\/passwd$/m, 'the target, never what it points at')
  assert.doesNotMatch(link.diff, /root:/)
  assert.equal((await fileDiffOf(gitAsync, dir, '../outside', { base: 'work' })).diff, '')
  assert.equal((await fileDiffOf(gitAsync, dir, 'new.txt', { base: 'branch' })).diff.length > 0, true)
})

test('ignoring whitespace drops a change that only re-indents', async () => {
  const { dir } = repo()
  writeFileSync(join(dir, 'a.txt'), 'one\n2\n   three\n')
  const plain = await fileDiffOf(gitAsync, dir, 'a.txt', { base: 'work' })
  assert.match(plain.diff, /^\+ {3}three$/m)
  const space = await changesOf(gitAsync, dir, { base: 'work', space: true })
  assert.equal(space.files.find(f => f.path === 'a.txt'), undefined)
  assert.equal((await fileDiffOf(gitAsync, dir, 'a.txt', { base: 'work', space: true })).diff, '')
})

test('on main there is no branch base; outside a repo, or with no main, it says why', async () => {
  const { dir, git } = repo()
  git('switch', '-qf', 'main')
  git('clean', '-fdq')
  const c = await changesOf(gitAsync, dir)
  assert.equal(c.base, 'work')
  assert.equal(c.main, null)
  assert.equal(c.counts.branch, null)
  await assert.rejects(changesOf(gitAsync, dir, { base: 'branch' }), (e: unknown) => e instanceof ChangesError && e.type === 'no-main')
  const bare = mkdtempSync(join(tmpdir(), 'changes-none-'))
  dirs.push(bare)
  await assert.rejects(changesOf(gitAsync, bare), (e: unknown) => e instanceof ChangesError && e.type === 'not-a-repo')
  await assert.rejects(changesOf(gitAsync, dir, { base: 'abcdef12' }), (e: unknown) => e instanceof ChangesError && e.type === 'git-failed')
})

test("the repo's own filters and hooks never run when its working tree is read", async () => {
  const { dir, git } = repo()
  const ran = join(dir, '..', `ran-${Date.now()}`)
  dirs.push(ran)
  git('config', 'filter.sly.clean', `touch ${ran}; cat`)
  git('config', 'filter.sly.required', 'true')
  git('config', 'core.hooksPath', '.hooks')
  mkdirSync(join(dir, '.hooks'))
  writeFileSync(join(dir, '.hooks', 'post-index-change'), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 })
  writeFileSync(join(dir, '.gitattributes'), '*.txt filter=sly\n')
  writeFileSync(join(dir, 'a.txt'), 'one\n2\nthree\nfour\n')
  const c = await changesOf(gitAsync, dir)
  assert.ok(c.files.some(f => f.path === 'a.txt'))
  await fileDiffOf(gitAsync, dir, 'a.txt', { base: 'work', full: true })
  assert.equal(existsSync(ran), false, 'nothing of the repo ran')
})

test('a folder that is gone says so, not that it has no repo', async () => {
  const { dir } = repo()
  await assert.rejects(changesOf(gitAsync, join(dir, 'gone')), (e: unknown) => e instanceof ChangesError && e.type === 'git-failed')
})

test('a worktree whose repo is gone is a git failure, not a folder with no repo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'changes-broken-'))
  dirs.push(dir)
  writeFileSync(join(dir, '.git'), `gitdir: ${join(dir, 'gone', '.git', 'worktrees', 'x')}\n`)
  await assert.rejects(changesOf(gitAsync, dir), (e: unknown) => e instanceof ChangesError && e.type === 'git-failed')
})

test('a new file reads as git would write it', () => {
  assert.equal(newFileDiff('e', { text: '', binary: false, isCut: false }).diff, 'diff --git a/e b/e\nnew file mode 100644\n')
  assert.match(newFileDiff('b', { text: '', binary: true, isCut: false }).diff, /Binary files \/dev\/null and b\/b differ/)
  assert.equal(newFileDiff('t', { text: 'a\nb\n', binary: false, isCut: false }).diff, 'diff --git a/t b/t\nnew file mode 100644\n--- /dev/null\n+++ b/t\n@@ -0,0 +1,2 @@\n+a\n+b\n')
})

test('the branch base is origin/main when the branch left it after local main fell behind', async () => {
  const { dir, git } = repo()
  git('add', '-A')
  git('commit', '-qm', 'Feature rest')
  git('switch', '-qc', 'upstream', 'main')
  writeFileSync(join(dir, 'up.txt'), 'from the remote\n')
  git('add', 'up.txt')
  git('commit', '-qm', 'Upstream work')
  git('update-ref', 'refs/remotes/origin/main', 'upstream')
  git('switch', '-qc', 'agent', 'origin/main')
  writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\n')
  git('commit', '-qam', 'Agent work')
  const c = await changesOf(gitAsync, dir)
  assert.equal(c.main, 'origin/main')
  assert.deepEqual(c.files.map(f => f.path), ['a.txt'])
  assert.deepEqual(c.commits.map(x => x.subject), ['Agent work'])
  git('switch', '-q', 'feature')
  const back = await changesOf(gitAsync, dir)
  assert.equal(back.main, 'main')
  assert.deepEqual(back.commits.map(x => x.subject), ['Feature rest', 'Add b', 'Number two'])
})

test("the branch base is origin's default branch when the repo has both main and master", async () => {
  const { dir, git } = repo()
  git('branch', 'master', 'feature~1')
  git('update-ref', 'refs/remotes/origin/master', 'master')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master')
  const c = await changesOf(gitAsync, dir)
  assert.equal(c.main, 'master')
  assert.deepEqual(c.commits.map(x => x.subject), ['Add b'])
})

const revOf = (c: Awaited<ReturnType<typeof changesOf>>, path: string) => c.files.find(f => f.path === path)?.rev

test("with the list's rev, every file's diff is the one read alone, from one git run", async () => {
  const { dir, git } = repo()
  git('mv', 'a.txt', 'a two.txt')
  const asked = [false, true].flatMap(space => ['work', 'branch', git('rev-parse', 'HEAD')].flatMap(base => [false, true].map(full => ({ base, space, full }))))
  await Promise.all(
    asked.map(async how => {
      let runs = 0
      const counted: Git = (cwd, args) => {
        runs++
        return gitAsync(cwd, args)
      }
      const c = await changesOf(counted, dir, how)
      runs = 0
      const kept = await Promise.all(c.files.map(f => fileDiffOf(counted, dir, f.path, { ...how, rev: c.rev })))
      assert.ok(runs <= 1, `${runs} git runs for ${c.files.length} files`)
      const alone = await Promise.all(c.files.map(f => fileDiffOf(gitAsync, dir, f.path, how)))
      assert.deepEqual(
        kept.map(d => [d.path, d.diff, d.rev]),
        c.files.map((f, i) => [f.path, alone[i].diff, f.rev]),
      )
    }),
  )
})

test('a rev holds while a file’s diff does, and only the changed file gets a new one', async () => {
  const { dir, git } = repo()
  const first = await changesOf(gitAsync, dir, { base: 'branch' })
  assert.equal((await changesOf(gitAsync, dir, { base: 'branch' })).rev, first.rev)
  writeFileSync(join(dir, 'a.txt'), 'one\n22\nthree\n')
  const second = await changesOf(gitAsync, dir, { base: 'branch' })
  assert.notEqual(second.rev, first.rev)
  assert.notEqual(revOf(second, 'a.txt'), revOf(first, 'a.txt'), 'same counts, other text')
  assert.equal(revOf(second, 'src/b.txt'), revOf(first, 'src/b.txt'))
  const work = await changesOf(gitAsync, dir, { base: 'work' })
  git('add', '.')
  git('commit', '-qm', 'All of it')
  writeFileSync(join(dir, 'src', 'b.txt'), 'b\nmore\nand more\n')
  assert.notEqual(revOf(await changesOf(gitAsync, dir, { base: 'work' }), 'src/b.txt'), revOf(work, 'src/b.txt'))
})

test('a file changed after its list is read as it is now, and says its rev isn’t the list’s', async () => {
  const { dir } = repo()
  const c = await changesOf(gitAsync, dir, { base: 'branch' })
  writeFileSync(join(dir, 'a.txt'), 'one\nlater\nthree\n')
  writeFileSync(join(dir, 'new.txt'), 'later too\n')
  const a = await fileDiffOf(gitAsync, dir, 'a.txt', { base: 'branch', rev: c.rev })
  assert.match(a.diff, /^\+later$/m)
  assert.equal(a.rev, null)
  const added = await fileDiffOf(gitAsync, dir, 'new.txt', { base: 'branch', rev: c.rev })
  assert.match(added.diff, /^\+later too$/m)
  assert.equal(added.rev, null)
})

test('a rev from another folder’s list, or one never given, reads the folder asked about', async () => {
  const one = repo()
  const two = repo()
  writeFileSync(join(two.dir, 'a.txt'), 'only here\n')
  const theirs = await changesOf(gitAsync, two.dir, { base: 'branch' })
  const got = await Promise.all([theirs.rev, 'made-up'].map(rev => fileDiffOf(gitAsync, one.dir, 'a.txt', { base: 'branch', rev })))
  for (const d of got) {
    assert.match(d.diff, /^\+2$/m)
    assert.equal(d.rev, null)
  }
})
