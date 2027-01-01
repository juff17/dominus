import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'

import type { Agent } from '../../agents/classify.ts'
import { git } from '../../core/git.ts'
import type { ForgeApp } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { agentsIn, sessionTree } from '../../agents/folders.ts'
import { type CloseWorld, type TreeOutcome, cleanSessionTree, closeWithTree } from './close-cleanup.ts'
import { ok } from '../../core/result.ts'
import { CLONE_URL, GITLAB_HOST, GROUP_PROJECT } from '../../../tests/fixtures/names.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'close-cleanup-')))
after(() => rmSync(root, { recursive: true, force: true }))
const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString().trim()
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

const GITLAB_URL = `ssh://git@${GITLAB_HOST}:2222/${GROUP_PROJECT}.git`
const HOSTS = { 'monitors.github': true, 'monitors.githubHosts': ['github.com'], 'monitors.gitlab': true, 'monitors.gitlabHosts': [`${GITLAB_HOST}:8443`] }

let n = 0
function checkout(url = CLONE_URL) {
  const dir = join(root, `case-${++n}`)
  const origin = join(dir, 'origin.git')
  const repo = join(dir, 'app')
  mkdirSync(dir)
  sh(dir, 'init', '-q', '--bare', origin)
  sh(dir, 'clone', '-q', origin, repo)
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  sh(repo, 'add', 'a.txt')
  sh(repo, 'commit', '-q', '-m', 'first')
  sh(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
  sh(repo, 'remote', 'set-url', '--push', 'origin', origin)
  sh(repo, 'remote', 'set-url', 'origin', url)
  const path = join(repo, '.claude', 'worktrees', 'AB-9-fix')
  sh(repo, 'worktree', 'add', '-q', '-b', 'AB-9-fix', path, 'HEAD')
  return { repo, path }
}

const agent = (id: string, cwd: string, o: Partial<Agent> = {}): Agent => ({ id, cwd, title: id, state: 'idle', monitors: [], ...o }) as unknown as Agent

function world(on: boolean | { saved: boolean; unsaved: boolean }, agents: Agent[] = [], app: ForgeApp = 'github', hosts: Partial<Settings> = {}) {
  const { saved, unsaved } = typeof on === 'boolean' ? { saved: on, unsaved: on } : on
  const proposed: { req: Record<string, unknown>; session: string }[] = []
  const w: CloseWorld = {
    settings: () => ({ ...HOSTS, ...hosts, automations: rulesWith({ [`${app}-ends-saved-remove`]: { isOn: saved }, [`${app}-ends-unsaved-remove`]: { isOn: unsaved } }) }) as unknown as Settings,
    git,
    removals: join(root, 'removals'),
    agents: () => agents,
    propose: async (req, session) => void proposed.push({ req, session }),
    log: quiet,
  }
  return { w, proposed }
}

const plain = (o: TreeOutcome) => {
  if (o.kind !== 'removed') return o
  const { rest: _, ...said } = o
  return said
}

test('finds the session worktree from a folder inside it', () => {
  const { repo, path } = checkout()
  assert.deepEqual(sessionTree(join(path, 'src')), { repo, path })
  assert.equal(sessionTree(repo), null)
})

test('with the setting off the worktree stays', async () => {
  const { path } = checkout()
  const { w } = world(false)
  assert.deepEqual(await cleanSessionTree(agent('a', path), w), { kind: 'off' })
  assert.ok(existsSync(path))
})

test('a clean worktree and its branch are deleted when the session closes', async () => {
  const { repo, path } = checkout()
  sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
  const { w, proposed } = world(true)
  assert.deepEqual(plain(await cleanSessionTree(agent('a', path), w)), { kind: 'removed', path, branch: 'AB-9-fix' })
  assert.ok(!existsSync(path))
  assert.equal(sh(repo, 'branch', '--list', 'AB-9-fix'), '')
  assert.equal(proposed.length, 0)
})

test('unsaved work goes to Approvals and the worktree stays', async () => {
  const { repo, path } = checkout()
  writeFileSync(join(path, 'b.txt'), 'b\n')
  sh(path, 'add', 'b.txt')
  sh(path, 'commit', '-q', '-m', 'work')
  writeFileSync(join(path, 'c.txt'), 'c\n')
  const { w, proposed } = world(true)
  assert.deepEqual(await cleanSessionTree(agent('a', path), w), { kind: 'asked', path, lost: ['1 uncommitted change', '1 unpushed commit'] })
  assert.ok(existsSync(path))
  assert.deepEqual(proposed, [{ session: 'a', req: { kind: 'worktree', path, repo, branch: 'AB-9-fix', app: 'github', lost: ['1 uncommitted change', '1 unpushed commit'] } }])
})

test('with one of the two rules on, only its kind of worktree goes', async () => {
  const clean = checkout()
  sh(clean.path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
  assert.deepEqual(await cleanSessionTree(agent('a', clean.path), world({ saved: false, unsaved: true }).w), { kind: 'off' })
  assert.ok(existsSync(clean.path))
  const dirty = checkout()
  writeFileSync(join(dirty.path, 'c.txt'), 'c\n')
  const { w, proposed } = world({ saved: true, unsaved: false })
  assert.deepEqual(await cleanSessionTree(agent('a', dirty.path), w), { kind: 'off' })
  assert.ok(existsSync(dirty.path))
  assert.equal(proposed.length, 0)
})

test('a repo follows the rules of the tab its origin is on, and only those', async () => {
  const removed = async (url: string, app: ForgeApp, hosts: Partial<Settings> = {}) => {
    const { path } = checkout(url)
    sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
    const { kind } = await cleanSessionTree(agent('a', path), world(true, [], app, hosts).w)
    assert.equal(existsSync(path), kind !== 'removed')
    return kind
  }
  assert.deepEqual([await removed(CLONE_URL, 'github'), await removed(CLONE_URL, 'gitlab')], ['removed', 'off'])
  assert.deepEqual([await removed(GITLAB_URL, 'gitlab'), await removed(GITLAB_URL, 'github')], ['removed', 'off'])
  assert.equal(await removed(CLONE_URL, 'github', { 'monitors.github': false }), 'none', 'GitHub is off in Settings')
})

test('a repo whose own tab has both rules off isn’t checked, so nothing says its worktree couldn’t be deleted', async () => {
  const { path } = checkout(GITLAB_URL)
  const { w } = world(true)
  const git: CloseWorld['git'] = async (cwd, args) => (args.includes('status') ? { ok: false, out: '', err: 'locked\n', exit: 128 } : w.git(cwd, args))
  assert.deepEqual(await cleanSessionTree(agent('a', path), { ...w, git }), { kind: 'off' })
})

test('a repo with no origin, or one on neither GitHub nor GitLab, keeps its worktree', async () => {
  const both = rulesWith(Object.fromEntries(['github', 'gitlab'].flatMap(app => ['saved', 'unsaved'].map(x => [`${app}-ends-${x}-remove`, { isOn: true }]))))
  const elsewhere = checkout('https://git.acme.test/jd/gizmo.git')
  const local = checkout()
  sh(local.repo, 'remote', 'remove', 'origin')
  const { w, proposed } = world(true)
  const settings = () => ({ ...w.settings(), automations: both })
  const kept = await Promise.all([elsewhere, local].map(({ path }) => cleanSessionTree(agent('a', path), { ...w, settings })))
  assert.deepEqual(kept, [{ kind: 'none' }, { kind: 'none' }])
  assert.deepEqual([existsSync(elsewhere.path), existsSync(local.path), proposed.length], [true, true, 0])
})

test('the main checkout, and a worktree another session still uses, are never touched', async () => {
  const { repo, path } = checkout()
  sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
  assert.deepEqual(await cleanSessionTree(agent('a', repo), world(true).w), { kind: 'none' })
  const other = agent('b', join(path, 'src'))
  assert.deepEqual(await cleanSessionTree(agent('a', path), world(true, [agent('a', path), other]).w), { kind: 'shared' })
  assert.ok(existsSync(path))
  assert.deepEqual(await cleanSessionTree(agent('a', path), world(true, [{ ...other, stopped: true }]).w), { kind: 'shared' }, 'a stopped agent can be restarted, and needs its folder')
  assert.deepEqual(await cleanSessionTree(agent('a', path), { ...world(true).w, agents: () => null }), { kind: 'shared' }, 'just after a start, who uses it isn’t known yet')
  sh(path, 'checkout', '-q', '--detach')
  assert.deepEqual(await cleanSessionTree(agent('a', path), world(true).w), { kind: 'none' })
  assert.ok(existsSync(path) && existsSync(repo))
})

test('when git cannot check or remove the worktree, or Approvals refuses the question, nothing is deleted', async () => {
  for (const broken of ['get-url', 'status', 'move', 'remove', 'propose']) {
    const { repo, path } = checkout()
    if (broken === 'propose') writeFileSync(join(path, 'c.txt'), 'c\n')
    else sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
    const { w } = world(true)
    const git: CloseWorld['git'] = async (cwd, args) => (args.includes(broken) ? { ok: false, out: '', err: 'locked\n', exit: 128 } : w.git(cwd, args))
    const propose = async () => {
      if (broken === 'propose') throw new Error('locked')
    }
    const o = await cleanSessionTree(agent('a', path), { ...w, git, propose })
    assert.deepEqual(o, { kind: 'failed', path, err: broken === 'status' ? 'git status failed' : 'locked' })
    assert.ok(existsSync(path), broken)
    assert.notEqual(sh(repo, 'branch', '--list', 'AB-9-fix'), '', broken)
  }
})

function nested(repo: string, branch: string, at = join(repo, '.claude', 'worktrees', branch)): string {
  sh(repo, 'worktree', 'add', '-q', '-b', branch, at, 'HEAD')
  sh(at, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`)
  return at
}

test('a worktree nested under its branch name is the one deleted, never the folder it shares with others', async () => {
  const { repo } = checkout()
  const path = nested(repo, 'feature/AB-10-new')
  const beside = nested(repo, 'feature/AB-11-other')
  assert.deepEqual(sessionTree(join(path, 'src')), { repo, path })
  assert.equal(sessionTree(join(repo, '.claude', 'worktrees', 'feature')), null)
  assert.deepEqual(agentsIn(path, [agent('b', beside), agent('c', join(path, 'src'))]).map(a => a.id), ['c'])
  const { w } = world(true, [agent('a', path), agent('b', beside)])
  assert.deepEqual(plain(await cleanSessionTree(agent('a', path), w)), { kind: 'removed', path, branch: 'feature/AB-10-new' })
  assert.deepEqual([existsSync(path), existsSync(beside)], [false, true])
})

test('a worktree that holds another worktree stays', async () => {
  const { repo, path } = checkout()
  sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
  const inner = nested(repo, 'AB-12-inner', join(path, 'inner'))
  assert.deepEqual(await cleanSessionTree(agent('a', path), world(true).w), { kind: 'shared' })
  assert.ok(existsSync(inner))
})

test('work that lands while its worktree goes is asked about, and one opened again meanwhile stays', async () => {
  for (const reopened of [false, true]) {
    const { path } = checkout()
    sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
    const agents = [agent('a', path, { pid: 41 })]
    const { w, proposed } = world(true, agents)
    const git: CloseWorld['git'] = async (cwd, args) => {
      if (args.includes('move') && reopened) agents[0] = agent('a', path, { pid: 42 })
      else if (args.includes('move')) writeFileSync(join(path, 'late.txt'), 'late\n')
      return w.git(cwd, args)
    }
    // ast-grep-ignore: await-in-loop
    const o = await cleanSessionTree(agent('a', path, { pid: 41 }), { ...w, git })
    assert.deepEqual(o, reopened ? { kind: 'shared' } : { kind: 'asked', path, lost: ['1 uncommitted change'] })
    assert.equal(proposed.length, reopened ? 0 : 1)
    assert.ok(existsSync(join(path, 'a.txt')))
    assert.equal(existsSync(join(path, 'late.txt')), !reopened)
  }
})

test('untracked files count as unsaved work, also where git is told to hide them', async () => {
  const { repo, path } = checkout()
  sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
  sh(repo, 'config', 'status.showUntrackedFiles', 'no')
  writeFileSync(join(path, 'c.txt'), 'c\n')
  assert.deepEqual(await cleanSessionTree(agent('a', path), world(true).w), { kind: 'asked', path, lost: ['1 uncommitted change'] })
})

test('files left behind after the close was answered leave a note', async t => {
  const { path } = checkout()
  sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
  writeFileSync(join(path, '..', '..', '..', '.git', 'info', 'exclude'), 'shut/\n')
  const shut = join(path, 'shut')
  mkdirSync(shut)
  writeFileSync(join(shut, 'x'), '')
  chmodSync(shut, 0o500)
  const { promise, resolve } = Promise.withResolvers<string[]>()
  const r = await closeWithTree(agent('a', path), async () => ok('Closed'), true, { ...world(true).w, note: (...said) => resolve(said) })
  assert.equal(r.message, `Closed Deleted its worktree ${path} and branch`)
  const [title, said] = await promise
  assert.ok(title === 'a' && said.startsWith(`Couldn’t delete its worktree ${path}: rm: `), said)
  const trees = join(path, '..')
  t.after(() => chmodSync(join(trees, readdirSync(trees)[0], 'shut'), 0o700))
})

test('a close whose worktree could not be deleted says so, and one nobody asked for leaves a note', async () => {
  const { path } = checkout()
  sh(path, 'push', '-q', 'origin', 'HEAD:refs/heads/AB-9-fix')
  const { w } = world(true)
  const notes: string[][] = []
  const failing = { ...w, git: (async (cwd, args) => (args.includes('move') ? { ok: false, out: '', err: 'it is locked\n', exit: 128 } : w.git(cwd, args))) as CloseWorld['git'], note: (...said: string[]) => void notes.push(said) }
  const said = `Couldn’t delete its worktree ${path}: it is locked`
  const asked = await closeWithTree(agent('a', path), async () => ok('Closed'), true, failing)
  assert.deepEqual([asked.isOk, asked.tone, asked.message, notes], [true, 'warn', `Closed ${said}`, []])
  await closeWithTree(agent('a', path), async () => ok('Closed'), false, failing)
  assert.deepEqual(notes, [['a', said, 'a']])
})
