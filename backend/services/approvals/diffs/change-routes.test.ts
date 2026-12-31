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
