import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../../agents/classify.ts'
import { rec } from '../../../core/json.ts'
import { logger } from '../../../core/log.ts'
import { changeRoutes } from './change-routes.ts'
import type { Context } from '../../../server/context.ts'
import { Problem, type Request } from '../../../server/http.ts'
import { askRoute } from '../../../../tests/ask-route.ts'

const root = mkdtempSync(join(tmpdir(), 'changes-routes-'))
after(() => rmSync(root, { recursive: true, force: true }))
const folder = (name: string): string => {
  const dir = join(root, name)
  mkdirSync(dir)
  return dir
}

const answer = async (path: string, cwd: string, query = ''): Promise<unknown> => {
  const agent = { id: 'a', title: 'draft-writer', cwd } as Agent
  const ctx = { log: logger('dominusd'), agent: () => agent } as unknown as Context
  const found = changeRoutes(ctx, () => {}).routes.find(r => r.method === 'GET' && r.path === path)
  assert.ok(found)
  try {
    const { status, json } = (await found.handler({ params: { agentId: 'a' }, query: new URLSearchParams(query) } as unknown as Request)) as { status: number; json?: unknown }
    return [status, rec(json).files]
  } catch (err) {
    assert.ok(err instanceof Problem)
    return [err.status, err.type]
  }
}
const LIST = '/v1/agents/{agentId}/changes'
const DIFF = '/v1/agents/{agentId}/changes/diff'

test('a folder with no git repo, or no folder at all, answers not-a-repo', async () => {
  const plain = folder('plain')
  assert.deepEqual(await answer(LIST, plain), [422, 'not-a-repo'])
  assert.deepEqual(await answer(DIFF, plain, 'path=a.txt'), [422, 'not-a-repo'])
  assert.deepEqual(await answer(LIST, ''), [422, 'not-a-repo'])
})

test('a folder that is gone, or whose worktree lost its repo, answers git-failed', async () => {
  const broken = folder('broken')
  writeFileSync(join(broken, '.git'), `gitdir: ${join(root, 'gone', '.git', 'worktrees', 'x')}\n`)
  assert.deepEqual(await answer(LIST, broken), [422, 'git-failed'])
  assert.deepEqual(await answer(LIST, join(root, 'nowhere')), [422, 'git-failed'])
})

test('a folder in a git repo answers its changes', async () => {
  const repo = folder('repo')
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0)
  writeFileSync(join(repo, 'new.txt'), 'new\n')
  const [status, files] = (await answer(LIST, repo)) as [number, { path: string; viewed: boolean }[]]
  assert.deepEqual([status, files.map(f => [f.path, f.viewed])], [200, [['new.txt', false]]])
})

type Listed = { base: string; files: { path: string; rev: string; viewed?: boolean }[]; commits: { sha: string }[] }

function twice(name: string) {
  const dir = folder(name)
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const write = (text: string) => writeFileSync(join(dir, 'a.ts'), text)
  const commit = (text: string) => {
    write(text)
    git('add', '.')
    git('commit', '-qm', text.trim())
  }
  git('init', '-q', '-b', 'main')
  commit('one\n')
  git('switch', '-qc', 'work')
  commit('two\n')
  commit('three\n')
  const agent = { id: `s-${name}`, title: 'refunds', cwd: dir } as Agent
  const ctx = { log: logger('dominusd'), agent: () => agent, changed: () => {} } as unknown as Context
  const ask = (route: string, o: { query?: string; body?: unknown }) => askRoute(changeRoutes(ctx, () => {}).routes, route, { params: { agentId: agent.id }, ...o })
  const list = async (query = ''): Promise<Listed> => {
    const reply = await ask('GET /v1/agents/{agentId}/changes', { query })
    assert.ok('json' in reply)
    return reply.json as Listed
  }
  const view = async (viewed: Record<string, unknown>): Promise<unknown> => {
    try {
      return (await ask('PUT /v1/agents/{agentId}/marks', { body: { viewed: { paths: ['a.ts'], ...viewed } } })).status
    } catch (err) {
      assert.ok(err instanceof Problem)
      return [err.status, err.type]
    }
  }
  const isViewed = async (query = '') => (await list(query)).files.find(f => f.path === 'a.ts')?.viewed
  return { write, list, view, isViewed }
}

test('one commit’s files can’t be marked viewed, so a tick there never covers what a later commit changed', async () => {
  const { list, view, isViewed } = twice('commits')
  const { commits } = await list()
  const first = commits[1].sha
  assert.deepEqual(await view({ base: first }), [422, 'one-commit'])
  assert.deepEqual(await view({ base: first, isOn: false }), [422, 'one-commit'])
  assert.equal(await isViewed(), false)
  assert.equal(await view({}), 204)
  assert.equal(await isViewed('base=branch'), true)
  const one = await list(`base=${first}`)
  assert.deepEqual([one.base, one.files.map(f => [f.path, 'viewed' in f])], [first, [['a.ts', false]]])
})

test('a tick for a file that changed since it was shown is refused, and one that names no version marks it as it is', async () => {
  const { write, list, view, isViewed } = twice('moving')
  const revOf = async (query = '') => ({ 'a.ts': (await list(query)).files[0].rev })
  const shown = await revOf()
  write('four\n')
  assert.deepEqual(await view({ revs: shown }), [409, 'changed-since'])
  assert.equal(await isViewed(), false)
  const spaced = await revOf('space=true')
  assert.equal(await view({ revs: spaced, space: true }), 204)
  assert.equal(await isViewed(), true)
  write('five\n')
  assert.equal(await view({ revs: shown, isOn: false }), 204)
  assert.equal(await view({}), 204)
  assert.equal(await isViewed(), true)
  write('six\n')
  assert.equal(await view({ revs: await revOf('base=work'), base: 'work' }), 204)
  assert.equal(await isViewed(), true)
})
