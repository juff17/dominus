import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { type Git, changeOf, gitAsync, parseNumstat } from './diff.ts'

const dirs: string[] = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'diff-out-'))
  dirs.push(dir)
  return dir
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'diff-'))
  dirs.push(dir)
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  writeFileSync(join(dir, '.gitattributes'), 'a.txt diff=shown\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  git('commit', '-qam', 'Change')
  return { dir, git }
}

const AS_OPTION = 'A ref from a request went to git as an option. Put every ref after --end-of-options, because a ref starting with - would be read as an option such as --output=<file>.'
const RAN_CONFIG = "Git on a proposal's worktree ran something from its config. Keep -c core.fsmonitor= and --no-textconv, because the agent controls that repo's config."
const TOOK_LOCK = "Read-only git rewrote the index. Run it with GIT_OPTIONAL_LOCKS=0, or it takes index.lock and fails an agent's commit running at the same time."

test('a ref shaped like an option is read as a ref, so a request can never make git write a file', async () => {
  const { dir } = repo()
  const out = scratch()
  await assert.rejects(changeOf(gitAsync, dir, `--output=${join(out, 'from')}`, 'HEAD'), AS_OPTION)
  await assert.rejects(changeOf(gitAsync, dir, 'HEAD~1', `--output=${join(out, 'to')}`), AS_OPTION)
  await assert.rejects(changeOf(gitAsync, dir, `--output=${join(out, 'file')}`, 'HEAD', 'a.txt', true), AS_OPTION)
  for (const name of ['from', 'to', 'file']) assert.equal(existsSync(join(out, name)), false, `${name}: ${AS_OPTION}`)
})

test("a diff of a proposal's worktree runs neither the fsmonitor nor the textconv driver its config names", async () => {
  const { dir, git } = repo()
  const out = scratch()
  const hook = join(out, 'fsmonitor')
  writeFileSync(hook, `#!/bin/sh\ntouch '${join(out, 'fsmonitor-ran')}'\nexit 1\n`, { mode: 0o755 })
  git('config', 'core.fsmonitor', hook)
  git('config', 'diff.shown.textconv', `touch '${join(out, 'textconv-ran')}'; cat`)
  writeFileSync(join(dir, 'a.txt'), 'three\n')
  const whole = await changeOf(gitAsync, dir, 'HEAD~1', 'HEAD')
  const one = await changeOf(gitAsync, dir, 'HEAD~1', 'HEAD', 'a.txt', true)
  await gitAsync(dir, ['status', '--porcelain'])
  assert.deepEqual(
    whole.files.map(f => [f.path, f.add, f.del]),
    [['a.txt', 1, 1]],
  )
  assert.match(one.diff, /^\+two$/m)
  assert.equal(existsSync(join(out, 'fsmonitor-ran')), false, RAN_CONFIG)
  assert.equal(existsSync(join(out, 'textconv-ran')), false, RAN_CONFIG)
})

test('read-only git leaves the index as it was, so an agent committing at the same time never meets index.lock', async () => {
  const { dir } = repo()
  const index = join(dir, '.git', 'index')
  const old = new Date(2001, 0, 1)
  utimesSync(join(dir, 'a.txt'), old, old)
  const before = readFileSync(index)
  await gitAsync(dir, ['status', '--porcelain'])
  assert.equal(existsSync(`${index}.lock`), false, TOOK_LOCK)
  assert.deepEqual(readFileSync(index), before, TOOK_LOCK)
})

test('counts cut off in the middle of a renamed file name no file, and an odd count is 0', () => {
  assert.deepEqual([...parseNumstat('1\t2\ta.ts\x003\t4\t\0old')], [['a.ts', { add: 1, del: 2, binary: false }]])
  assert.equal(parseNumstat(`${'9'.repeat(400)}\t1\ta.ts\0`).get('a.ts')?.add, 0)
  assert.deepEqual(parseNumstat('1e999\tx\ta.ts\0').get('a.ts'), { add: 1, del: 0, binary: false })
})

const NAMES = ['plain.txt', 'with space.txt', 'ünïcode.txt', 'tab\there.txt', 'quote".txt', 'a b/b c.txt']

function counting() {
  const runs: string[][] = []
  const git: Git = (cwd, args) => {
    runs.push(args)
    return gitAsync(cwd, args)
  }
  return { runs, git }
}

test('every file between two commits shows the diff git gives for it alone, whatever its name or change', async () => {
  const { dir, git } = repo()
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join('')
  mkdirSync(join(dir, 'a b'))
  for (const name of [...NAMES, 'gone.txt', 'moved.txt', 'mode.sh', 'empty.txt']) writeFileSync(join(dir, name), `${name}\n${name === 'moved.txt' ? long.replaceAll('line', 'moved') : long}`)
  writeFileSync(join(dir, 'raw.bin'), Buffer.from([0, 1, 2]))
  symlinkSync('plain.txt', join(dir, 'kind'))
  git('add', '.')
  git('commit', '-qm', 'Before')
  const from = git('rev-parse', 'HEAD')
  for (const name of NAMES) writeFileSync(join(dir, name), long.replace('line 15', '-- a/other.txt\ndiff --git a/x b/x'))
  rmSync(join(dir, 'gone.txt'))
  git('mv', 'moved.txt', 'moved to.txt')
  chmodSync(join(dir, 'mode.sh'), 0o755)
  writeFileSync(join(dir, 'empty.txt'), '')
  writeFileSync(join(dir, 'raw.bin'), Buffer.from([0, 3]))
  rmSync(join(dir, 'kind'))
  writeFileSync(join(dir, 'kind'), 'a file now\n')
  git('add', '-A')
  git('commit', '-qm', 'After')
  const to = git('rev-parse', 'HEAD')
  const { files } = await changeOf(gitAsync, dir, from, to)
  assert.deepEqual(files.map(f => f.path).sort(), [...NAMES, 'gone.txt', 'moved to.txt', 'mode.sh', 'empty.txt', 'raw.bin', 'kind'].sort())
  const asked = files.flatMap(f => [false, true].map(full => ({ f, full })))
  await Promise.all(
    asked.map(async ({ f, full }) => {
      const kept = await changeOf(gitAsync, dir, from, to, f.path, full)
      const alone = git('diff', '-M', ...(full ? ['-U1000000'] : []), from, to, '--', f.path, ...(f.old ? [f.old] : []))
      assert.equal(kept.diff.trim().replace(/"?[ab]\/.*/g, ''), alone.replace(/"?[ab]\/.*/g, ''), `${f.path}, ${full ? 'whole' : 'folded'}`)
      assert.notEqual(kept.diff, '', f.path)
    }),
  )
})

test('opening every file of a push reads git once per kind of diff, not once per file', async () => {
  const { dir, git } = repo()
  const from = git('rev-parse', 'HEAD')
  const names = Array.from({ length: 12 }, (_, i) => `f${i}.txt`)
  for (const name of names) writeFileSync(join(dir, name), `${name}\n`)
  git('add', '.')
  git('commit', '-qm', 'Many')
  const to = git('rev-parse', 'HEAD')
  const { runs, git: counted } = counting()
  await changeOf(counted, dir, from, to)
  const got = await Promise.all(names.flatMap(n => [changeOf(counted, dir, from, to, n), changeOf(counted, dir, from, to, n, true)]))
  assert.ok(got.every((d, i) => d.diff.includes(`+${names[Math.floor(i / 2)]}`)))
  assert.equal(runs.length, 4, 'the counts, the names, the diffs and the whole files')
})

test('a diff to a name that can move, such as HEAD, is read again each time', async () => {
  const { dir, git } = repo()
  assert.match((await changeOf(gitAsync, dir, 'HEAD~1', 'HEAD', 'a.txt')).diff, /^\+two$/m)
  writeFileSync(join(dir, 'a.txt'), 'three\n')
  git('commit', '-qam', 'Again')
  assert.match((await changeOf(gitAsync, dir, 'HEAD~1', 'HEAD', 'a.txt')).diff, /^\+three$/m)
})

test('when the whole diff can’t be read, one file still is', async () => {
  const { dir, git } = repo()
  const [from, to] = [git('rev-parse', 'HEAD~1'), git('rev-parse', 'HEAD')]
  const fails: Git = async (cwd, args) => {
    if (args.includes('-U1000000') && !args.includes('--')) throw new Error('timed out')
    return gitAsync(cwd, args)
  }
  assert.match((await changeOf(fails, dir, from, to, 'a.txt', true)).diff, /^\+two$/m)
})

test('a file on the 16 MB cut of the whole diff is still read to its end, and one cut at 1 MB says so', async () => {
  const { dir, git } = repo()
  const from = git('rev-parse', 'HEAD')
  const line = `${'x'.repeat(1023)}\n`
  writeFileSync(join(dir, 'b-big.txt'), line.repeat(16 * 1024 - 200))
  const last = [...Array.from({ length: 400 }, (_, i) => `${i} ${'y'.repeat(1000)}`), 'the end', ''].join('\n')
  writeFileSync(join(dir, 'c-on-the-cut.txt'), last)
  git('add', '.')
  git('commit', '-qm', 'Big')
  const to = git('rev-parse', 'HEAD')
  const [big, cut] = await Promise.all(['b-big.txt', 'c-on-the-cut.txt'].map(p => changeOf(gitAsync, dir, from, to, p)))
  assert.equal(big.isCut, true)
  assert.match(cut.diff, /^\+the end$/m, 'A diff that git’s output limit cut short was shown as whole. Drop the last file of a cut diff, so it is read alone.')
  assert.equal(cut.isCut, false)
})
