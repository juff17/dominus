import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { changeOf, gitAsync, parseNumstat } from './diff.ts'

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
