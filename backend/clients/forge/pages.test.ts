import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RunResult, Runner } from '../../core/proc.ts'
import { graphqlPages, restPages, withPage } from './pages.ts'
import { GITHUB_PAGES, forgeClient } from './prs.ts'
import { pipelinesClient } from './pipelines.ts'
import { LOGIN } from '../../../tests/fixtures/names.ts'

const ok = (v: unknown): RunResult => ({ ok: true, out: JSON.stringify(v), err: '', exit: 0 })
const range = (n: number, from = 0) => Array.from({ length: n }, (_, i) => from + i)

test('REST pages are read until one comes back short, and a cap that cuts it short is told', async () => {
  const asked: number[] = []
  const short = await restPages(async page => (asked.push(page), page < 3 ? range(10) : range(4)), 10, 5)
  assert.equal(short.length, 24)
  assert.deepEqual(asked, [1, 2, 3])
  let cut = 0
  const capped = await restPages(async () => range(10), 10, 2, pages => {
    cut = pages
  })
  assert.deepEqual([capped.length, cut], [20, 2])
})

test('withPage keeps the other parameters', () => {
  assert.equal(withPage('merge_requests?scope=all&state=opened', 100, 2), 'merge_requests?scope=all&state=opened&per_page=100&page=2')
  assert.equal(withPage('projects/a%2Fb/pipelines/9/jobs', 100, 1), 'projects/a%2Fb/pipelines/9/jobs?per_page=100&page=1')
})

test('GraphQL pages are added to the connection until hasNextPage is false, or the cap', async () => {
  const conn = { nodes: [1], pageInfo: { hasNextPage: true, endCursor: 'c1' } }
  const afters: string[] = []
  await graphqlPages(conn, async after => (afters.push(after), after === 'c1' ? { nodes: [2], pageInfo: { hasNextPage: true, endCursor: 'c2' } } : { nodes: [3], pageInfo: { hasNextPage: false } }), 5)
  assert.deepEqual([conn.nodes, afters], [[1, 2, 3], ['c1', 'c2']])
  const endless = { nodes: [0], pageInfo: { hasNextPage: true, endCursor: 'x' } }
  let cut = 0
  await graphqlPages(endless, async () => ({ nodes: [1], pageInfo: { hasNextPage: true, endCursor: 'x' } }), 3, pages => {
    cut = pages
  })
  assert.deepEqual([endless.nodes.length, cut], [3, 3])
})

const quiet = () => {
  const logged: [string, string, Record<string, unknown>][] = []
  const at = (level: string) => (m: string, f: Record<string, unknown> = {}) => void logged.push([level, m, f])
  return { logged, log: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') } }
}

const ghPr = (i: number) => ({ id: `PR${i + 1}`, number: i + 1, url: `https://github.com/jd/x/pull/${i + 1}`, repository: { nameWithOwner: 'jd/x' }, commits: { nodes: [] } })

test('GitHub: a search with more than one page of PRs is followed to the end', async () => {
  const calls: string[][] = []
  const run: Runner = async args => {
    calls.push(args)
    const query = args.find(a => a.startsWith('query=')) ?? ''
    if (query.includes('viewer { login }')) {
      const empty = { nodes: [], pageInfo: { hasNextPage: false } }
      return ok({ data: { viewer: { login: LOGIN }, mine: { nodes: range(50).map(ghPr), pageInfo: { hasNextPage: true, endCursor: 'p2' } }, review: empty, reviewed: empty, assigned: empty } })
    }
    return ok({ data: { search: { nodes: range(7, 50).map(ghPr), pageInfo: { hasNextPage: false } } } })
  }
  const { log } = quiet()
  const r = await forgeClient({ run, log }).fetch('gh', 'github.com')
  assert.equal(r.ok, true)
  assert.equal(r.prs.length, 57)
  assert.equal(r.isPartial, undefined, 'every page was read')
  const follow = calls[1]
  assert.ok(follow.includes('after=p2'))
  assert.ok(follow.some(a => a.startsWith('q=') && a.includes('author:@me')))
})

test('GitHub: a search past its cap stops there and logs it at debug', async () => {
  let n = 0
  const run: Runner = async args => {
    const query = args.find(a => a.startsWith('query=')) ?? ''
    const page = { nodes: range(50, n).map(ghPr), pageInfo: { hasNextPage: true, endCursor: `c${n}` } }
    n += 50
    if (query.includes('viewer { login }')) return ok({ data: { viewer: { login: LOGIN }, mine: page, review: { nodes: [] }, reviewed: { nodes: [] } } })
    return ok({ data: { search: page } })
  }
  const { log, logged } = quiet()
  const r = await forgeClient({ run, log }).fetch('gh', 'github.com')
  assert.equal(r.prs.length, 50 * GITHUB_PAGES.search)
  assert.equal(r.isPartial, true)
  assert.ok(logged.some(([level, m, f]) => level === 'debug' && m === 'pages truncated' && f.what === 'mine'))
})

test('GitHub: a later page that fails keeps the first page’s PRs and logs the failure', async () => {
  const more = { hasNextPage: true, endCursor: 'c2' }
  const run: Runner = async args => {
    const query = args.find(a => a.startsWith('query=')) ?? ''
    if (!query.includes('viewer { login }')) return { ok: false, out: '', err: 'HTTP 502', exit: 1 }
    const pr = { ...ghPr(0), reviewThreads: { nodes: [{ isResolved: false }], pageInfo: more } }
    return ok({ data: { viewer: { login: LOGIN }, mine: { nodes: [pr, ghPr(1)], pageInfo: more }, review: { nodes: [] }, reviewed: { nodes: [] } } })
  }
  const { log, logged } = quiet()
  const r = await forgeClient({ run, log }).fetch('gh', 'github.com')
  assert.equal(r.ok, true)
  assert.equal(r.prs.length, 2)
  assert.equal(r.prs[0].reviews.threads, 1)
  assert.equal(r.isPartial, true)
  const failed = logged.filter(([level, m]) => level === 'warn' && m === 'pages not fetched').map(([, , f]) => f.what)
  assert.deepEqual(failed, ['mine', 'threads'])
})

test('GitLab: a list past its cap says some PRs may be missing, and one that just fills it does not', async () => {
  const read = async (total: number) => {
    const run: Runner = async args => {
      const path = args.at(-1) ?? ''
      if (path === 'user') return ok({ username: LOGIN })
      if (!path.includes('reviewer_username=')) return ok(path.startsWith('merge_requests') ? [] : {})
      const q = new URLSearchParams(path.split('?')[1])
      const per = Number(q.get('per_page'))
      const from = (Number(q.get('page')) - 1) * per
      const mr = (i: number) => ({ iid: i + 1, project_id: 4, web_url: `https://gl.example/a/b/-/merge_requests/${i + 1}`, author: { username: 'raj' }, references: { full: `a/b!${i + 1}` } })
      return ok(range(total).slice(from, from + per).map(mr))
    }
    const r = await forgeClient({ run, log: quiet().log }).fetch('gl', 'gl.example')
    return [r.ok, r.prs.length, r.isPartial ?? false]
  }
  assert.deepEqual(await read(101), [true, 100, true])
  assert.deepEqual(await read(100), [true, 100, false])
})

test('GitLab: when only the PRs assigned to you can’t be read, the rest still show, marked as maybe not all', async () => {
  const run: Runner = async args => {
    const path = args.at(-1) ?? ''
    if (path === 'user') return ok({ username: LOGIN })
    if (path.includes('scope=assigned_to_me')) return { ok: false, out: '', err: 'glab: 502 Bad Gateway', exit: 1 }
    if (path.includes('scope=created_by_me')) return ok([{ iid: 1, project_id: 4, web_url: 'https://gl.example/a/b/-/merge_requests/1', author: { username: LOGIN }, references: { full: 'a/b!1' } }])
    return ok(path.startsWith('merge_requests') ? [] : {})
  }
  const r = await forgeClient({ run, log: quiet().log }).fetch('gl', 'gl.example')
  assert.deepEqual([r.ok, r.prs.length, r.isPartial], [true, 1, true])
})

test('a pipeline with more than a page of jobs reads them all, up to the cap', async () => {
  const read = async (lastPage: number) => {
    const run: Runner = async args => {
      const path = args.at(-1) ?? ''
      if (path.endsWith('projects/a%2Fb')) return ok({ default_branch: 'main' })
      if (path.includes('/pipelines?')) return ok([{ id: 9, ref: 'main', status: 'running' }])
      const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
      return ok(range(page < lastPage ? 100 : 20).map(i => ({ id: page * 1000 + i, name: `j${i}`, stage: 'test', status: 'success' })))
    }
    const { log, logged } = quiet()
    const r = await pipelinesClient({ run, log }).fetch({ forge: 'gl', host: 'gl.example', me: LOGIN, started: [], projects: ['a/b'], refs: ['default branch'], prs: [] })
    return [r.ok, r.pipes[0].stages[0].total, logged.filter(([, m]) => m === 'pages truncated').map(([, , f]) => f.what)]
  }
  assert.deepEqual(await read(3), [true, 220, []])
  assert.deepEqual(await read(20), [true, 500, ['jobs']])
})
