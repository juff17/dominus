import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = mkdtempSync(join(tmpdir(), 'todo-cli-'))
after(() => rmSync(ROOT, { recursive: true, force: true }))
process.env.AGENT_HUB_LOG_DIR = join(ROOT, 'logs')
process.env.TODO_FILE = join(ROOT, 'todos.json')
const { CliError, claudeSession, parse, tab } = await import('./todo-cli.ts')
const { TABS_SOCKET } = await import('../../core/paths.ts')

test('flags go anywhere among the words, take = or the next word, and -- ends them', () => {
  const flags = { cat: 'value', all: 'bool', image: 'list' } as const
  assert.deepEqual(parse(['fix', '--cat', 'bug', 'it', '--all'], flags), { opts: { cat: 'bug', all: true }, rest: ['fix', 'it'] })
  assert.deepEqual(parse(['--image=a.png', '--image', 'b.png', '--', '--cat', 'x'], flags), { opts: { image: ['a.png', 'b.png'] }, rest: ['--cat', 'x'] })
  assert.throws(() => parse(['--cat'], flags), CliError)
  assert.throws(() => parse(['--nope'], flags), CliError)
})

test('the tab is the pane, with the tab server’s start time when it answers', () => {
  const env = { TMUX_PANE: '%3', TMUX: `/run/tmux/${TABS_SOCKET},1,2` }
  assert.deepEqual(
    tab(env, () => ({ ok: true, out: '1700000000\n', err: '', exit: 0 })),
    { pane: '%3', paneServer: '1700000000' },
  )
  assert.deepEqual(tab({ ...env, TMUX: '/run/tmux/other,1,2' }, () => assert.fail('not the tab server')), {})
  assert.deepEqual(tab({}, () => assert.fail('not in tmux')), {})
})

const logged = () => {
  try {
    return readFileSync(join(process.env.AGENT_HUB_LOG_DIR!, 'todo.log'), 'utf8')
  } catch {
    return ''
  }
}

test('a tab server out of reach, as from the sandbox, leaves the item without its start time, quietly', () => {
  const env = { TMUX_PANE: '%3', TMUX: `/run/tmux/${TABS_SOCKET},1,2` }
  const refused = () => ({ ok: false, out: '', err: 'error connecting to /run/tmux/ghostty (Operation not permitted)', exit: 1 })
  assert.deepEqual(tab(env, refused), { pane: '%3' })
  assert.deepEqual(tab({ ...env, DOMINUS_SANDBOX: '1' }, refused), { pane: '%3' })
  assert.doesNotMatch(logged(), /WARN/)
})

test('the Claude session is the nearest parent with a session file', () => {
  const claude = join(ROOT, 'claude')
  mkdirSync(join(claude, 'sessions'), { recursive: true })
  writeFileSync(join(claude, 'sessions', '20.json'), JSON.stringify({ sessionId: 's-20', name: 'fixer' }))
  const parents: Record<number, number> = { 40: 30, 30: 20, 20: 1 }
  assert.deepEqual(claudeSession(40, claude, pid => parents[pid]), { session: 's-20', agent: 'fixer' })
  assert.deepEqual(claudeSession(30, join(ROOT, 'none'), pid => parents[pid]), {})
  assert.deepEqual(claudeSession(40, join(ROOT, 'none'), pid => parents[pid], [{ sessionId: 'a-1', pid: 20, cwd: '/p' }]), { session: 'a-1', agent: '' })
})

const SHIM = fileURLToPath(new URL('../dominus-todo', import.meta.url))
const env = {
  ...process.env,
  HOME: ROOT,
  XDG_STATE_HOME: join(ROOT, 'state'),
  XDG_CACHE_HOME: join(ROOT, 'cache'),
  AGENT_HUB_SETTINGS: join(ROOT, 'settings.json'),
  CLAUDE_CONFIG_DIR: join(ROOT, 'claude-none'),
  TMUX: '',
  TMUX_PANE: '',
}
const todo = (...args: string[]) => spawnSync(process.execPath, [SHIM, ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 10_000 })

test('add, list, edit, done and rm, through bin/dominus-todo', () => {
  const added = todo('add', '--cat', 'bug', '--by', 'you', 'the', 'build', 'breaks')
  assert.equal(added.status, 0, added.stderr)
  const id = added.stdout.match(/^Added (\w+): the build breaks \(bug, none\)$/m)?.[1]
  assert.ok(id, added.stdout)
  assert.match(todo('list').stdout, new RegExp(`^${id}  \\[ \\] bug     the build breaks  \\(none · `))
  assert.match(todo('edit', id, '--note', 'since Tuesday').stdout, new RegExp(`^Edited ${id}: the build breaks`))
  assert.equal(JSON.parse(todo('list', '--json').stdout)[0].note, 'since Tuesday')
  assert.match(todo('done', id).stdout, new RegExp(`^Done ${id}: the build breaks`))
  assert.match(todo('list').stdout, /^No open todos in /)
  assert.match(todo('rm', id).stdout, new RegExp(`^Removed ${id}`))
})

test('a mistake says why on stderr and exits 1; help says how on stdout', () => {
  const r = todo('add', '--cat', 'nonsense', 'x')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /^dominus-todo: unknown category "nonsense"; use bug, feature/)
  assert.equal(todo('done', 'zzz').status, 1)
  const help = todo('help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /^dominus-todo add \[--cat C\]/)
})

test('in a sandbox that closes the list, a change says to use the todo tools', { skip: process.getuid?.() === 0 }, () => {
  const shut = join(ROOT, 'shut')
  mkdirSync(shut, { mode: 0o500 })
  const r = spawnSync(process.execPath, [SHIM, 'add', 'x'], { cwd: ROOT, env: { ...env, TODO_FILE: join(shut, 'todos.json'), DOMINUS_SANDBOX: '1' }, encoding: 'utf8', timeout: 10_000 })
  assert.equal(r.status, 1)
  assert.equal(r.stderr, 'dominus-todo: a sandboxed agent can’t change the todo list here. Use the dominus todo tools\n')
})
