import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { bringsOf, claudeConfig, isTrusted, isUntrusted, trustFolder, trustRoot, untrustedOf } from './trust.ts'

const quiet = { info: () => {}, error: () => {} }
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], { cwd, stdio: 'ignore' })

function place(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'trust-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  git(repo, 'init', '-q')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x')
  git(repo, 'worktree', 'add', '-q', join(root, 'beside'))
  git(repo, 'worktree', 'add', '-q', join(repo, '.claude', 'worktrees', 'inside'))
  const file = join(root, '.claude.json')
  const trusting = (...dirs: string[]) => writeFileSync(file, JSON.stringify({ projects: Object.fromEntries(dirs.map(d => [d, { hasTrustDialogAccepted: true }])) }))
  return { root, repo, file, trusting, beside: join(root, 'beside'), inside: join(repo, '.claude', 'worktrees', 'inside') }
}

test('only the refusal a trust can fix counts', () => {
  assert.ok(isUntrusted('Workspace not trusted. Run `claude` in /work once and accept the trust prompt, then retry.'))
  assert.ok(!isUntrusted('Workspace not trusted. /gone could not be resolved on disk.'))
  assert.ok(!isUntrusted('Workspace not trusted. The home directory is trusted one session at a time'))
})

test("Claude Code's config sits in its config folder, or in the home folder", () => {
  assert.equal(claudeConfig({ CLAUDE_CONFIG_DIR: '/c', HOME: '/h' }), '/c/.claude.json')
  assert.equal(claudeConfig({ HOME: '/h' }), '/h/.claude.json')
})

test('a trusted repo covers its subfolders and worktrees', t => {
  const p = place(t)
  p.trusting(p.repo)
  for (const dir of [p.repo, join(p.repo, 'src'), p.beside, p.inside]) {
    assert.equal(trustRoot(dir), p.repo)
    assert.ok(isTrusted(dir, p.file), dir)
  }
})

test("a trusted parent doesn't cover a repo, and a trusted worktree covers only itself", t => {
  const p = place(t)
  p.trusting(p.root, p.beside)
  assert.ok(!isTrusted(p.repo, p.file))
  assert.ok(isTrusted(p.beside, p.file))
  mkdirSync(join(p.root, 'plain', 'kid'), { recursive: true })
  assert.ok(isTrusted(join(p.root, 'plain', 'kid'), p.file), 'a folder outside any repo takes its parent’s trust')
})

test('trusting a worktree records the main repo and keeps the rest of the config', t => {
  const p = place(t)
  writeFileSync(p.file, JSON.stringify({ theme: 'dark', projects: { '/other': { x: 1 }, [p.repo]: { history: [1], hasTrustDialogAccepted: false } } }))
  trustFolder(p.beside, p.file, quiet)
  assert.deepEqual(JSON.parse(readFileSync(p.file, 'utf8')), { theme: 'dark', projects: { '/other': { x: 1 }, [p.repo]: { history: [1], hasTrustDialogAccepted: true } } })
  assert.equal(statSync(p.file).mode & 0o777, 0o600)
  assert.ok(!existsSync(`${p.file}.lock`))
})

test('a missing config is made, and a linked one is written through', t => {
  const p = place(t)
  trustFolder(p.repo, p.file, quiet)
  assert.ok(isTrusted(p.repo, p.file))
  const link = join(p.root, 'link.json')
  const target = join(p.root, 'target.json')
  writeFileSync(target, '{}')
  symlinkSync(target, link)
  trustFolder(p.repo, link, quiet)
  assert.ok(isTrusted(p.repo, target))
})

test('a config Dominus cannot read is left as it is', t => {
  const p = place(t)
  for (const text of ['{ broken', '[]', '{"projects":[]}']) {
    writeFileSync(p.file, text)
    assert.throws(() => trustFolder(p.repo, p.file, quiet), /Couldn’t trust/)
    assert.equal(readFileSync(p.file, 'utf8'), text)
  }
})

test('a repo says what its own settings bring', t => {
  const p = place(t)
  assert.deepEqual(bringsOf(p.repo), [])
  const file = '.claude/settings.json'
  writeFileSync(join(p.repo, file), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'a' }, { command: 'b' }] }] }, permissions: { allow: ['Bash(ls)'] }, apiKeyHelper: 'x', env: { A: '1' } }))
  writeFileSync(join(p.repo, '.mcp.json'), JSON.stringify({ mcpServers: { db: {} } }))
  assert.deepEqual(bringsOf(p.repo), [
    { what: '2 hooks', file },
    { what: '1 helper command', file },
    { what: '1 environment variable', file },
    { what: '1 allowed action', file },
    { what: '1 MCP server', file: '.mcp.json' },
  ])
  assert.equal(untrustedOf(p.beside, '/home/x', p.file)?.folder, p.repo)
  p.trusting(p.repo)
  assert.equal(untrustedOf(p.beside, '/home/x', p.file), null)
})

test("the home folder isn't offered, as Claude Code trusts it one session at a time", t => {
  const p = place(t)
  assert.equal(untrustedOf(p.root, p.root, p.file), null)
})

test('trusting waits for Claude Code’s own lock, so a running session’s write is kept', t => {
  const p = place(t)
  p.trusting()
  const lock = `${p.file}.lock`
  mkdirSync(lock)
  const at = Date.now() / 1000 - 5
  utimesSync(lock, at, at)
  spawn('sh', ['-c', 'sleep 0.3; printf %s "$1" > "$2"; rmdir "$2.lock"', 'sh', JSON.stringify({ theme: 'dark', projects: {} }), p.file], { stdio: 'ignore' })
  trustFolder(p.repo, p.file, quiet)
  assert.equal(JSON.parse(readFileSync(p.file, 'utf8')).theme, 'dark', 'Claude Code holds .claude.json.lock for up to 10 s; taking it sooner loses a session’s write')
  assert.ok(isTrusted(p.repo, p.file))
})
