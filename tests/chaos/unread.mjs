import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { asAgentOf } from '../e2e/ask.mjs'
import { GITLAB_HOST, PROJECT, pullUrl } from '../fixtures/names.ts'

/**
 * @typedef {import('./cases.mjs').Case} Case
 * @typedef {Awaited<ReturnType<import('./cases.mjs').Harness['start']>>} Api
 */

const urlsAt = async (api, host) => (await api.get('/v1/prs')).body.prs.filter(p => p.host === host).map(p => p.url).sort()
const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/forge/${name}`, import.meta.url), 'utf8'))

/** @param {string} name @param {string} part @param {string} says @param {import('./cases.mjs').Gap[]} gaps @returns {Case} */
const boardCase = (name, part, says, gaps) => ({
  name,
  says,
  gaps,
  run: async h => {
    const api = await h.start()
    await api.post('/v1/tickets/refresh?wait=true')
    const shown = async () => {
      const { tickets, board } = (await api.get('/v1/tickets')).body
      return { tickets: tickets.map(x => [x.key, x.column]), board }
    }
    const had = await shown()
    assert.ok(had.tickets.length)
    for (const answer of [{ status: 500, body: {} }, { body: {} }]) {
      h.w.jiraSaid.set(part, answer)
      await api.post('/v1/tickets/refresh?fresh=true&wait=true')
      assert.deepEqual(await shown(), had, 'the board read before is gone')
      assert.ok((await api.get('/v1/tickets')).body.fetch.err, 'nobody is told')
    }
    if (part.startsWith('/sprint')) assert.ok((await api.get('/v1/tickets/fields?fresh=true')).status >= 400, 'a draft would be filed to the backlog')
  },
})

/** @param {import('./cases.mjs').Harness} h @param {string} list */
async function keepsPipelines(h, list) {
  const api = await h.start()
  await api.post('/v1/prs/refresh?wait=true')
  const shown = async () => (await api.get('/v1/pipelines')).body.pipelines.filter(p => p.project === 'platform/api' && !p.pr).map(p => [p.number, p.state, p.stages.length])
  const had = await shown()
  assert.ok(had.length)
  for (const [more, answer] of [['', '{}'], ['.err', 'glab: 500 Internal Server Error\n']]) {
    h.w.forgeSays(`glab/projects_platform%2Fapi_${list}.json${more}`, answer)
    await api.post('/v1/prs/refresh?wait=true')
    assert.deepEqual(await shown(), had, 'the pipelines read before are gone')
    assert.ok((await api.get('/v1/pipelines')).body.hosts.find(x => x.host === GITLAB_HOST).missed?.includes('platform/api'), 'nobody is told')
  }
}

/** @type {Case[]} */
export const UNREAD = [
  boardCase('sprints-unread', '/sprint?state=', 'a failed read of the sprints keeps the board, and offers no backlog in its place', [
    { file: '/clients/jira/jira.ts', from: "pickSprint(listIn(sprints, 'values', 'sprints'))", to: 'pickSprint(rec(sprints).values)', says: /the board read before is gone/ },
    { file: '/clients/jira/jira-writer.ts', from: "sprintsOf(listIn(sprints, 'values', 'sprints'))", to: 'sprintsOf(rec(sprints).values)', says: /filed to the backlog/ },
  ]),
  boardCase('columns-unread', '/configuration', 'a failed read of the columns keeps the board', [{ file: '/clients/jira/jira.ts', from: "listIn(rec(conf).columnConfig, 'columns', 'columns')", to: '', says: /the board read before is gone/ }]),
  {
    name: 'gitlab-prs-unread',
    says: 'a GitLab list of PRs that fails or is no list keeps the PRs read before',
    gaps: [{ file: '/clients/forge/prs.ts', from: 'listOf(await json(api(withPage(path, PER, page))), what)', to: 'list(await json(api(withPage(path, PER, page))))', says: /the PRs read before are gone/ }],
    run: async h => {
      const api = await h.start()
      await api.post('/v1/prs/refresh?wait=true')
      const had = await urlsAt(api, GITLAB_HOST)
      assert.ok(had.length)
      for (const [name, answer] of [['glab/merge_requests_mine.json', {}], ['glab/merge_requests_mine.json.err', 'glab: 500 Internal Server Error\n']]) {
        h.w.forgeSays(String(name), answer)
        await api.post('/v1/prs/refresh?wait=true')
        assert.deepEqual(await urlsAt(api, GITLAB_HOST), had, 'the PRs read before are gone')
        assert.ok((await api.get('/v1/prs')).body.hosts.find(x => x.host === GITLAB_HOST).err, 'nobody is told')
      }
    },
  },
  {
    name: 'github-prs-part-unread',
    says: 'a GitHub answer that lacks one of its lists keeps the PRs that list gave before',
    gaps: [{ file: '/clients/forge/prs.ts', from: "mine: more.lost.includes('mine')", to: 'mine: false', says: /the PRs read before are gone/ }],
    run: async h => {
      const api = await h.start()
      await api.post('/v1/prs/refresh?wait=true')
      const had = await urlsAt(api, 'github.com')
      const answer = fixture('gh-graphql.json')
      answer.data.mine = null
      h.w.forgeSays('gh-graphql.json', answer)
      await api.post('/v1/prs/refresh?wait=true')
      assert.deepEqual(await urlsAt(api, 'github.com'), had, 'the PRs read before are gone')
      assert.equal((await api.get('/v1/prs')).body.hosts.find(x => x.host === 'github.com').isPartial, true)
    },
  },
  {
    name: 'assigned-prs-unread',
    says: 'a failed read of the PRs assigned to you keeps the ones read before',
    gaps: [{ file: '/clients/forge/prs.ts', from: '{ review: isAssignedLost }', to: '{}', says: /the PRs read before are gone/ }],
    run: async h => {
      const [mine] = fixture('glab/merge_requests_mine.json')
      const url = `https://${GITLAB_HOST}/platform/api/-/merge_requests/530`
      h.w.forgeSays('glab/merge_requests_assigned.json', [{ ...mine, iid: 530, web_url: url, author: { username: 'amy' }, references: { full: 'platform/api!530' } }])
      const api = await h.start()
      await api.post('/v1/prs/refresh?wait=true')
      assert.ok((await urlsAt(api, GITLAB_HOST)).includes(url))
      h.w.forgeSays('glab/merge_requests_assigned.json.err', 'glab: 500 Internal Server Error\n')
      await api.post('/v1/prs/refresh?wait=true')
      assert.ok((await urlsAt(api, GITLAB_HOST)).includes(url), 'the PRs read before are gone')
    },
  },
  {
    name: 'pipelines-unread',
    says: 'a list of pipelines that fails or is no list keeps the pipelines read before, and names the project',
    gaps: [{ file: '/clients/forge/pipe-sources.ts', from: "list(listOf(answer, 'pipelines'))", to: 'list(answer)', says: /the pipelines read before are gone/ }],
    run: h => keepsPipelines(h, 'pipelines'),
  },
  {
    name: 'jobs-unread',
    says: 'a list of a pipeline’s jobs that fails or is no list keeps the pipelines read before, and names the project',
    gaps: [{ file: '/clients/forge/pipelines.ts', from: "page => listOf(page, 'jobs')", to: 'page => list(page)', says: /the pipelines read before are gone/ }],
    run: h => keepsPipelines(h, 'pipelines_4510_jobs'),
  },
  {
    name: 'github-runs-unread',
    says: 'a list of GitHub runs that is no list keeps the runs read before, and names the repo',
    gaps: [{ file: '/clients/forge/pipe-sources.ts', from: "list(listOf(rec(answer).workflow_runs, 'workflow runs'))", to: 'list(rec(answer).workflow_runs)', says: /the runs read before are gone/ }],
    run: async h => {
      const api = await h.start()
      await api.post('/v1/prs/refresh?wait=true')
      const shown = async () => (await api.get('/v1/pipelines')).body.pipelines.filter(p => p.project === PROJECT).map(p => [p.number, p.state, p.stages.length])
      const had = await shown()
      assert.ok(had.length)
      h.w.forgeSays('gh/repos_jd_gizmo_actions_runs_pr.json', { message: 'try later' })
      await api.post('/v1/prs/refresh?wait=true')
      assert.deepEqual(await shown(), had, 'the runs read before are gone')
      assert.ok((await api.get('/v1/pipelines')).body.hosts.find(x => x.host === 'github.com').missed?.includes(PROJECT), 'nobody is told')
    },
  },
  {
    name: 'github-comments-unread',
    says: 'GitHub review threads that come as no list are an error, never no comments',
    gaps: [{ file: '/services/approvals/threads.ts', from: "listOf(found.nodes, 'review threads')", to: 'found.nodes', says: /read as no comments/ }],
    run: async h => {
      const api = await h.start()
      assert.equal((await api.post('/v1/proposals/1006-comment-gizmo/approve?wait=true')).body.isOk, true)
      h.w.forgeSays('gh-graphql.json', { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: '' }, nodes: null } } } } })
      const r = await api.call('GET', `/v1/posted-comments?prUrl=${encodeURIComponent(pullUrl(77))}`, undefined, asAgentOf(h.w))
      assert.equal(r.body.type, 'forge-failed', `read as no comments: ${JSON.stringify(r.body)}`)
    },
  },
  {
    name: 'comments-unread',
    says: 'review comments that can’t be read are an error, never no comments',
    gaps: [{ file: '/core/forge.ts', from: 'listOf(key ? (data as Record<string, unknown> | null)?.[key] : data, path)', to: '[data].flat().filter(Array.isArray)', says: /read as no comments/ }],
    run: async h => {
      const api = await h.start()
      const mr = `https://${GITLAB_HOST}/jd/ci-demo/-/merge_requests/128`
      assert.equal((await api.post('/v1/proposals/1007-comment-ci/approve?wait=true')).body.isOk, true)
      const DISCUSSIONS = 'glab/projects_jd%2Fci-demo_merge_requests_128_discussions.json'
      for (const [name, answer] of [[DISCUSSIONS, { message: 'try later' }], [`${DISCUSSIONS}.err`, 'glab: 500 Internal Server Error\n']]) {
        h.w.forgeSays(String(name), answer)
        const r = await api.call('GET', `/v1/posted-comments?prUrl=${encodeURIComponent(mr)}`, undefined, asAgentOf(h.w))
        assert.equal(r.body.type, 'forge-failed', `read as no comments: ${JSON.stringify(r.body)}`)
      }
    },
  },
]
