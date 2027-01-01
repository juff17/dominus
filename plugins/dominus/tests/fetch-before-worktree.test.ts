import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

const HOOK = join(import.meta.dirname, '..', 'hooks', 'fetch-before-worktree.sh')

function world(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), 'fetch-hook-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const settings = join(tmp, 'settings.json')
  const env: Record<string, string> = { ...(Object.fromEntries(Object.entries(process.env).filter(([k, v]) => !k.startsWith('GIT_') && v !== undefined)) as Record<string, string>), HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', AGENT_HUB_SETTINGS: settings }
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const up = join(tmp, 'up')
  mkdirSync(up)
  git(up, 'init', '-q')
  writeFileSync(join(up, 'notes.txt'), 'one\n')
  git(up, 'add', 'notes.txt')
  git(up, 'commit', '-q', '-m', 'one')
  const repo = join(tmp, 'repo')
  git(tmp, 'clone', '-q', up, repo)
  git(up, 'commit', '-q', '--allow-empty', '-m', 'two')
  const send = (input: string): string => {
    const r = spawnSync(HOOK, [], { input, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const said = (tool: string, toolInput: Record<string, unknown>, cwd = repo) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, cwd })
  const hook = (...args: Parameters<typeof said>) => send(said(...args))
  const fetched = () => git(repo, 'rev-parse', 'origin/main') === git(up, 'rev-parse', 'main')
  const checkout = () => ({
    head: git(repo, 'rev-parse', 'HEAD'),
    branch: git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'),
    status: git(repo, 'status', '--porcelain'),
    notes: readFileSync(join(repo, 'notes.txt'), 'utf8'),
  })
  const assertNewWorktreeStartsClean = () => {
    const wt = join(tmp, 'wt')
    git(repo, 'worktree', 'add', '-q', '-b', 'wt', wt, 'origin/main')
    assert.equal(git(wt, 'rev-parse', 'HEAD'), git(up, 'rev-parse', 'main'))
    assert.equal(git(wt, 'status', '--porcelain'), '')
    assert.equal(readFileSync(join(wt, 'notes.txt'), 'utf8'), 'one\n')
  }
  return { tmp, env, settings, repo, git, send, said, hook, fetched, checkout, assertNewWorktreeStartsClean }
}

test('EnterWorktree with a new name fetches', t => {
  const w = world(t)
  assert.equal(w.fetched(), false)
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), true)
})

test('git worktree add in Bash fetches; other git commands do not', t => {
  const w = world(t)
  w.hook('Bash', { command: 'git worktree list' })
  assert.equal(w.fetched(), false)
  w.hook('Bash', { command: 'git worktree add -b x ../wt origin/main' })
  assert.equal(w.fetched(), true)
})

test('a command that adds no worktree starts no jq, even in a worktree’s own folder', t => {
  const w = world(t)
  const ran = join(w.tmp, 'ran')
  const bin = join(w.tmp, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'jq'), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 })
  w.env.PATH = `${bin}:${w.env.PATH}`
  const inside = join(w.repo, '.claude/worktrees/fix-x')
  for (const command of ['git status', `ls ${inside}/src`, 'printf "a\\tb"\ngit log']) w.hook('Bash', { command }, inside)
  assert.equal(existsSync(ran), false)
  w.hook('Bash', { command: 'git worktree add ../wt' }, inside)
  assert.equal(existsSync(ran), true)
})

test('a worktree command still fetches however its JSON is written', t => {
  const plain = ['Bash', { command: 'git worktree add ../wt' }] as const
  for (const [tool, input, from, to] of [
    [...plain, 'worktree', '\\u0077orktree'],
    [...plain, 'worktree', 'work\\u0074ree'],
    [...plain, 'worktree add', 'worktree\\tadd'],
    [...plain, 'worktree add', 'worktree\\u0020add'],
    [...plain, 'worktree add', 'worktree  add'],
    ['EnterWorktree', { name: 'fix-x' }, '"tool_name":', '"tool_name" : '],
    ['EnterWorktree', { name: 'fix-x' }, 'EnterWorktree', 'Enter\\u0057orktree'],
  ] as const) {
    const w = world(t)
    const raw = w.said(tool, input)
    assert.ok(raw.includes(from))
    w.send(raw.replace(from, to))
    assert.equal(w.fetched(), true, `${from} as ${to}`)
  }
})

test('entering an existing worktree does not fetch', t => {
  const w = world(t)
  w.hook('EnterWorktree', { path: w.repo })
  assert.equal(w.fetched(), false)
})

test('the setting turns it off, and a broken settings file reads as on', t => {
  const w = world(t)
  writeFileSync(w.settings, JSON.stringify({ 'worktree.fetch': false }))
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), false)
  writeFileSync(w.settings, '{not json')
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), true)
})

test('a fetch that fails warns without blocking, and outside git it does nothing', t => {
  const w = world(t)
  w.git(w.repo, 'remote', 'set-url', 'origin', join(w.tmp, 'gone'))
  const out = JSON.parse(w.hook('EnterWorktree', { name: 'fix-x' }))
  assert.match(out.systemMessage, /git fetch origin failed/)
  assert.equal('decision' in out, false)
  assert.equal(w.hook('EnterWorktree', { name: 'fix-x' }, w.tmp), '')
})

test('behind its remote: the fetch moves origin/main and not main', t => {
  const w = world(t)
  const before = w.checkout()
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), true)
  assert.deepEqual(w.checkout(), before)
  assert.equal(w.git(w.repo, 'rev-list', '--count', 'main..origin/main'), '1')
  w.assertNewWorktreeStartsClean()
})

test('ahead with a commit not pushed: the commit stays on main and out of the new worktree', t => {
  const w = world(t)
  writeFileSync(join(w.repo, 'notes.txt'), 'local\n')
  w.git(w.repo, 'commit', '-q', '-am', 'local')
  const before = w.checkout()
  w.hook('Bash', { command: 'git worktree add -b x ../wt origin/main' })
  assert.equal(w.fetched(), true)
  assert.deepEqual(w.checkout(), before)
  assert.equal(w.git(w.repo, 'rev-list', '--count', 'origin/main..main'), '1')
  w.assertNewWorktreeStartsClean()
})

test('dirty with a modified tracked file: the change stays put and out of the new worktree', t => {
  const w = world(t)
  writeFileSync(join(w.repo, 'notes.txt'), 'edited, not committed\n')
  const before = w.checkout()
  assert.equal(before.status, 'M notes.txt')
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), true)
  assert.deepEqual(w.checkout(), before)
  w.assertNewWorktreeStartsClean()
})

test('repo config that names an fsmonitor, a hooks folder or an upload-pack runs nothing, and the fetch still goes', t => {
  const w = world(t)
  const hooks = join(w.tmp, 'hooks')
  mkdirSync(hooks)
  const scripts = [join(w.tmp, 'fsmonitor'), join(w.tmp, 'upload-pack'), join(hooks, 'reference-transaction')]
  for (const path of scripts) writeFileSync(path, `#!/bin/sh\ntouch '${path}.ran'\nexit 0\n`, { mode: 0o755 })
  w.git(w.repo, 'config', 'core.fsmonitor', join(w.tmp, 'fsmonitor'))
  w.git(w.repo, 'config', 'core.hooksPath', hooks)
  w.git(w.repo, 'config', 'remote.origin.uploadpack', join(w.tmp, 'upload-pack'))
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.deepEqual(
    scripts.filter(path => existsSync(`${path}.ran`)),
    [],
    "fetch-before-worktree ran something from the repo's config. The fetch runs by itself in a repo the agent can write, so keep the -c flags that turn off fsmonitor, hooks and ext::, and pass --upload-pack=git-upload-pack on the command line, because git takes the repo's own uploadpack over -c.",
  )
  assert.equal(w.fetched(), true)
})

test('a program the repo’s own config names never runs, and a plain ssh key does', t => {
  const w = world(t)
  const ran = join(w.tmp, 'ran')
  const evil = join(w.tmp, 'evil')
  writeFileSync(evil, `#!/bin/sh\necho "$@" >${ran}\nexit 1\n`, { mode: 0o755 })
  for (const [url, key, value] of [
    ['ssh://git@127.0.0.1:1/x', 'core.sshCommand', evil],
    ['ssh://git@127.0.0.1:1/x', 'core.sshCommand', `ssh -o ProxyCommand=${evil}`],
    ['git://127.0.0.1:1/x', 'core.gitProxy', evil],
  ]) {
    w.git(w.repo, 'config', 'remote.origin.url', url)
    w.git(w.repo, 'config', key, value)
    assert.match(w.hook('EnterWorktree', { name: 'fix-x' }), /git fetch origin failed/)
    assert.equal(existsSync(ran), false, `${key} ${value}`)
    w.git(w.repo, 'config', '--unset', key)
  }
  const bin = join(w.tmp, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\necho "$@" >${ran}\nexit 1\n`, { mode: 0o755 })
  w.env.PATH = `${bin}:${w.env.PATH}`
  w.git(w.repo, 'config', 'remote.origin.url', 'ssh://git@127.0.0.1/x')
  w.git(w.repo, 'config', 'core.sshCommand', 'ssh -i ~/.ssh/work')
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.match(readFileSync(ran, 'utf8'), /-i .*\.ssh\/work/)
})

test('the user’s own ssh wrapper and per-host credential helper still run, and an alternate’s command does not', t => {
  const w = world(t)
  const ran = join(w.tmp, 'ran')
  const wrap = join(w.tmp, 'wrap')
  writeFileSync(wrap, `#!/bin/sh\necho "$@" >>${ran}\nexit 1\n`, { mode: 0o755 })
  const mine = join(w.tmp, 'mine')
  const own = join(w.tmp, 'own')
  writeFileSync(own, `[core]\n\tsshCommand = ${wrap} -F x\n`)
  writeFileSync(mine, `[includeIf "gitdir:${w.repo}/"]\n\tpath = ${own}\n`)
  w.env.GIT_CONFIG_GLOBAL = mine
  w.git(w.repo, 'config', 'remote.origin.url', 'ssh://git@127.0.0.1/x')
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.match(readFileSync(ran, 'utf8'), /-F x/)
  rmSync(ran)
  w.env.GIT_CONFIG_GLOBAL = '/dev/null'
  w.git(w.repo, 'config', 'remote.origin.url', join(w.tmp, 'up'))
  w.git(w.repo, 'config', 'core.alternateRefsCommand', wrap)
  mkdirSync(join(w.repo, '.git/objects/info'), { recursive: true })
  writeFileSync(join(w.repo, '.git/objects/info/alternates'), `${join(w.tmp, 'up/.git/objects')}\n`)
  w.hook('EnterWorktree', { name: 'fix-x' })
  assert.equal(w.fetched(), true)
  assert.equal(existsSync(ran), false)
})

test('only the user’s credential helpers are asked, a per-host one included', async t => {
  const w = world(t)
  const server = createServer((_req, res) => void res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }).end())
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const asked = (name: string) => join(w.tmp, `asked-${name}`)
  const mine = join(w.tmp, 'mine')
  writeFileSync(mine, `[credential "${url}"]\n\thelper =\n\thelper = "!touch ${asked('mine')};"\n`)
  w.env.GIT_CONFIG_GLOBAL = mine
  w.git(w.repo, 'config', 'remote.origin.url', `${url}/x.git`)
  w.git(w.repo, 'config', `credential.${url}.helper`, `!touch ${asked('repo')};`)
  const child = spawn(HOOK, [], { env: w.env, stdio: ['pipe', 'ignore', 'inherit'] })
  child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'EnterWorktree', tool_input: { name: 'fix-x' }, cwd: w.repo }))
  await new Promise(done => child.once('close', done))
  assert.deepEqual([existsSync(asked('mine')), existsSync(asked('repo'))], [true, false])
})
