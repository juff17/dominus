import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { asAgentOf, until } from '../e2e/ask.mjs'
import { GITLAB_HOST, PROJECT, pullUrl } from '../fixtures/names.ts'

/**
 * @typedef {import('./cases.mjs').Case} Case
 * @typedef {import('./cases.mjs').Gap} Gap
 * @typedef {import('./cases.mjs').Harness} Harness
 * @typedef {Awaited<ReturnType<Harness['start']>>} Api
 * @typedef {'drop' | 'silence'} How
 * @typedef {{ name: string, says: string, silent?: boolean, gaps: Gap[], run: (h: Harness, how: How) => Promise<void> }} Sent
 */

const BRANCH = 'jd/sync-retry'
const PULLS = `repos/${PROJECT}/pulls`
const COMMENTS = `${PULLS}/77/comments`
const RETRY = 'projects/platform%2Fapi/jobs/9000/retry'
const RETRY_ALL = 'projects/platform%2Fapi/pipelines/4510/retry'
const PLAY = 'projects/platform%2Fapi/jobs/9001/play'
const MOVES = '/issue/ENG-1/transitions'
const STANDS = '?fields=assignee,status'
const SETTLE_MS = 2500
const ASKS_FIRST = { file: '/services/approvals/forge.ts', from: 'if (!isUnanswered(e)) throw e', to: 'throw e', says: /it was told as/ }

/** @param {Harness} h @param {string} path */
const sentTo = (h, path) => h.w.calls('forge-calls').filter(c => c.includes('-X') && c.includes(path)).length

/** @param {Harness} h @param {string} part */
const jiraGot = (h, part) => h.w.calls('jira-calls').filter(c => c.url.includes(part)).length

/** @param {Harness} h @param {'gh' | 'glab'} cli @param {string} path @param {How} how @param {Record<string, unknown>} [then] */
const lose = (h, cli, path, how, then = {}) => h.w.forgeSays(`${cli}-POST/${path.replaceAll('/', '_')}.json.lost`, { how, then })

/** @param {() => number} count */
async function once(count) {
  assert.equal(count(), 1, 'it was not sent once')
  const end = performance.now() + SETTLE_MS
  await until('the wait to end', () => {
    assert.equal(count(), 1, 'it was sent again')
    return performance.now() > end
  })
}

/** @param {Harness} h @param {Api} api @param {string} id @param {RegExp} says @param {() => number} count */
async function isUnknown(h, api, id, says, count) {
  const before = (await api.get(`/v1/proposals/${id}`)).body
  assert.equal(before.status, 'pending')
  const r = await api.post(`/v1/proposals/${id}/approve?wait=true`)
  assert.equal(r.body.isOk, false, 'it was told as done')
  assert.match(r.body.message, says, `it was told as: ${r.body.message}`)
  const again = await api.call('POST', `/v1/proposals/${id}/self-approve?wait=true`, {}, asAgentOf(h.w))
  assert.equal(again.status, 403, 'its agent may send it again')
  await once(count)
  const p = (await api.snapshot()).proposals.find(x => x.id === id)
  assert.equal(p?.status, 'failed', 'it is no longer in Approvals')
  assert.match(p.result.message, says)
}

/** @param {Harness} h @param {string} id */
function proposeOpen(h, id) {
  const { lease, head } = h.w.shas
  const command = `git push --receive-pack=git-receive-pack --no-follow-tags --no-recurse-submodules --force-with-lease=${BRANCH}:${lease} --end-of-options origin ${head}:refs/heads/${BRANCH}`
  const pr = { key: `github.com/${PROJECT}@${BRANCH}`, url: '', host: 'github.com', project: PROJECT, number: '', forge: 'github', repo: 'gizmo', ref: BRANCH }
  const p = { id, kind: 'open', status: 'pending', at: Date.now(), title: 'Open PR', key: 'open', session: 's-mon', claude_session: 's-mon', pr, worktree: join(h.w.root, 'projects', 'gizmo'), remote: 'origin', branch: BRANCH, local: BRANCH, base: 'main', lease, head, commits: [], checks: [], removes: [], pr_title: 'Retry the sync', body: 'Retries the sync.', command }
  writeFileSync(join(h.w.env.XDG_STATE_HOME, 'dominus', 'approvals', `${id}.json`), JSON.stringify(p))
  h.w.forgeSays(`gh/repos_${PROJECT.replace('/', '_')}_pulls.json`, [])
}

/** @param {Api} api @param {string} app @param {string} event */
async function letAgents(api, app, event) {
  const rules = (await api.get('/v1/automations')).body.rules.filter(x => x.app === app && x.event === event)
  assert.ok(rules.length)
  const r = await api.put(`/v1/automations/${app}/${event}`, { rules: rules.map(x => ({ ...x, gate: 'agent' })) })
  assert.equal(r.status, 200)
}

/** @param {Harness} h @param {Api} api @param {string} gate */
async function retryGate(h, api, gate) {
  const rules = (await api.get('/v1/automations')).body.rules.filter(x => x.app === 'gitlab' && x.event === 'flaky')
  await api.put('/v1/automations/gitlab/flaky', { rules: rules.map(x => ({ ...x, gate })) })
  const job = { id: '9000', name: 'scan', stage: 'test' }
  return (await api.call('POST', '/v1/proposals', { kind: 'retry', pipelineUrl: `https://${GITLAB_HOST}/platform/api/-/pipelines/4512`, job, reason: 'The runner died' }, asAgentOf(h.w))).body.id
}

/** @type {Sent[]} */
const SENT = [
  {
    name: 'push',
    says: 'is looked for on the branch, and told as pushed',
    silent: true,
    gaps: [{ file: '/services/approvals/babysit.ts', from: 'if (now !== str(p.head)) throw err', to: 'throw err', says: /the push was told as failed/ }],
    run: async (h, how) => {
      const hook = join(h.w.origin, 'hooks', 'post-receive')
      const pushes = join(h.w.root, 'pushes')
      writeFileSync(hook, `#!/bin/sh\necho pushed >>"${pushes}"\n${how === 'drop' ? 'kill -9 $PPID' : 'exec sleep 600'}\n`, { mode: 0o755 })
      const api = await h.start()
      const r = await api.post('/v1/proposals/1001-push-gizmo/approve?wait=true')
      assert.ok(existsSync(pushes) && h.pushed())
      assert.equal(r.body.isOk, true, `the push was told as failed: ${r.body.message}`)
      await once(h.pushes)
    },
  },
  {
    name: 'push-unseen',
    says: 'that can’t be looked for is told as unknown, and is not pushed again',
    gaps: [{ file: '/services/approvals/babysit.ts', from: "throw new OnlyUserError(t('approvals.unansweredPush'", to: "throw new Error(String('approvals.unansweredPush'", says: /it was told as/ }],
    run: async h => {
      const pushes = join(h.w.root, 'pushes')
      writeFileSync(join(h.w.origin, 'hooks', 'post-receive'), `#!/bin/sh\necho pushed >>"${pushes}"\nmv "${h.w.origin}" "${h.w.origin}.gone"\nkill -9 $PPID\n`, { mode: 0o755 })
      const api = await h.start()
      const r = await api.post('/v1/proposals/1001-push-gizmo/approve?wait=true')
      assert.match(r.body.message, /jd\/sync-retry may be pushed already/, `it was told as: ${r.body.message}`)
      renameSync(`${h.w.origin}.gone`, h.w.origin)
      const again = await api.post('/v1/proposals/1001-push-gizmo/approve?wait=true')
      assert.equal(again.body.isOk, true, again.body.message)
      await once(h.pushes)
    },
  },
  {
    name: 'open',
    says: 'is looked for, and its link is told',
    gaps: [{ file: '/services/approvals/open.ts', from: 'if (!isUnanswered(e)) throw new Error', to: 'throw new Error', says: /the PR was told as not opened/ }],
    run: async (h, how) => {
      proposeOpen(h, '2001-open')
      lose(h, 'gh', PULLS, how, { [`gh/repos_${PROJECT.replace('/', '_')}_pulls.json`]: [{ html_url: pullUrl(80) }] })
      const api = await h.start()
      const r = await api.post('/v1/proposals/2001-open/approve?wait=true')
      assert.equal(r.body.isOk, true, `the PR was told as not opened: ${r.body.message}`)
      assert.ok(r.body.message.includes(pullUrl(80)))
      await once(() => sentTo(h, PULLS))
    },
  },
  {
    name: 'open-unseen',
    says: 'that can’t be found is told as unknown',
    gaps: [{ file: '/services/approvals/open.ts', from: 'if (!url) throw unknown', to: '', says: /it was told as done/ }],
    run: async (h, how) => {
      proposeOpen(h, '2001-open')
      lose(h, 'gh', PULLS, how)
      await isUnknown(h, await h.start(), '2001-open', /may be open already/, () => sentTo(h, PULLS))
    },
  },
  {
    name: 'comment',
    says: 'is told as unknown, and isn’t sent again',
    silent: true,
    gaps: [ASKS_FIRST],
    run: async (h, how) => {
      lose(h, 'gh', COMMENTS, how)
      await isUnknown(h, await h.start(), '1006-comment-gizmo', /may be posted already\. Check PR!77 first/, () => sentTo(h, COMMENTS))
    },
  },
  {
    name: 'reply',
    says: 'is told as unknown, and only the user may send it again',
    gaps: [ASKS_FIRST, { file: '/services/approvals/settled.ts', from: "new Set(['reply', ", to: 'new Set([', says: /its agent may send it again/ }],
    run: async (h, how) => {
      const discussions = 'projects/jd%2Fci-demo/merge_requests/128/discussions'
      const api = await h.start()
      const found = JSON.parse(readFileSync(new URL('../fixtures/forge/glab/projects_jd%252Fci-demo_merge_requests_128_discussions.json', import.meta.url), 'utf8'))
      const path = `${discussions}/${found.find(d => d.notes.some(n => n.id === 12))?.id}/notes`
      lose(h, 'glab', path, how)
      await letAgents(api, 'gitlab', 'answer')
      await isUnknown(h, api, '1002-reply-ci', /may be posted already\. Check MR!128 first/, () => sentTo(h, path))
    },
  },
  {
    name: 'retry',
    says: 'is told as unknown, and an agent that asks again waits for the user',
    gaps: [ASKS_FIRST, { file: '/services/approvals/settled.ts', from: ", ...RUNS])", to: '])', says: /it was sent again/ }],
    run: async (h, how) => {
      const api = await h.start()
      lose(h, 'glab', RETRY, how)
      const count = () => sentTo(h, RETRY)
      await isUnknown(h, api, await retryGate(h, api, 'ask'), /scan may be running already/, count)
      const again = await retryGate(h, api, 'auto')
      await once(count)
      assert.equal((await api.get(`/v1/proposals/${again}`)).body.status, 'pending')
    },
  },
  {
    name: 'retry-all',
    says: 'on a whole pipeline is told as unknown',
    gaps: [{ file: '/services/monitors/model.ts', from: 'if (isUnanswered(err)) {', to: 'if (!err) {', says: /it was told as/ }],
    run: async (h, how) => {
      const api = await h.start()
      await api.post('/v1/prs/refresh?wait=true')
      h.w.forgeSays('glab/projects_platform%2Fapi_pipelines_4510.json', { id: 4510, ref: 'main', sha: 'abc', status: 'failed', source: 'push', updated_at: '2026-11-20T10:12:00Z' })
      const jobs = ['build', 'test'].map((name, i) => ({ id: 9101 + i, name, stage: name, status: 'failed', allow_failure: false, web_url: `https://${GITLAB_HOST}/platform/api/-/jobs/${9101 + i}`, commit: { id: 'abc' } }))
      h.w.forgeSays('glab/projects_platform%2Fapi_pipelines_4510_jobs.json', jobs)
      lose(h, 'glab', RETRY_ALL, how)
      const { key } = (await api.get('/v1/pipelines')).body.pipelines.find(p => p.number === 4510)
      const r = await api.post(`/v1/pipelines/${encodeURIComponent(key)}/actions?wait=true`, { action: 'retry' })
      assert.match(r.body.title ?? r.body.message, /may have worked/, `it was told as: ${r.body.title}`)
      await once(() => sentTo(h, RETRY_ALL))
    },
  },
  {
    name: 'gate',
    says: 'run from the pipelines screen is told as unknown',
    gaps: [{ file: '/services/monitors/model.ts', from: 'if (r.isUnsure) return', to: 'if (!r) return', says: /it was told as/ }],
    run: async (h, how) => {
      const api = await h.start()
      await api.post('/v1/prs/refresh?wait=true')
      lose(h, 'glab', PLAY, how)
      const { key, gates } = (await api.get('/v1/pipelines')).body.pipelines.find(p => p.number === 4512)
      const r = await api.post(`/v1/pipelines/${encodeURIComponent(key)}/actions?wait=true`, { action: 'run', gateKey: gates.find(g => g.name === 'deploy:prod-1').key })
      assert.match(r.body.title ?? r.body.message, /Asked to run deploy:prod-1.*may have worked/, `it was told as: ${r.body.title}`)
      await once(() => sentTo(h, PLAY))
    },
  },
  {
    name: 'jira-comment',
    says: 'is told as unknown, and only the user may send it again',
    silent: true,
    gaps: [{ file: '/services/approvals/jira.ts', from: 'if (!mayHaveWorked(err)) throw err', to: 'throw err', says: /it was told as/ }],
    run: async (h, how) => {
      const api = await h.start()
      const made = await api.call('POST', '/v1/proposals', { kind: 'jira', ticket: 'ENG-1', body: 'Tested: it works.' }, asAgentOf(h.w))
      await letAgents(api, 'jira', 'comment')
      h.w.jiraSaid.set('/issue/ENG-1/comment', { method: 'POST', lost: how })
      await isUnknown(h, api, made.body.id, /may be posted already\. Check ENG-1 first/, () => jiraGot(h, '/issue/ENG-1/comment'))
    },
  },
  {
    name: 'move',
    says: 'is looked for in Jira, and told as moved',
    silent: true,
    gaps: [{ file: '/clients/jira/jira.ts', from: 'return went ? null : lost', to: 'return lost', says: /the move was told as failed/ }],
    run: async (h, how) => {
      const api = await h.start()
      await api.post('/v1/tickets/refresh?wait=true')
      h.w.jiraSaid.set(MOVES, { method: 'POST', lost: how })
      const r = await api.post('/v1/tickets/ENG-1/move?wait=true', { columnId: 's3' })
      assert.equal(r.body.isOk, true, `the move was told as failed: ${r.body.title}`)
      await once(() => jiraGot(h, MOVES))
      assert.equal((await api.get('/v1/tickets')).body.tickets.find(x => x.key === 'ENG-1').column, 's3')
    },
  },
  {
    name: 'move-unseen',
    says: 'that can’t be checked is told as unknown, and the board is read again',
    gaps: [{ file: '/clients/jira/jira.ts', from: '{ ...fail(e), isUnsure: true }', to: 'fail(e)', says: /it was told as/ }, { file: '/services/tickets/service.ts', from: 'if (r.isUnsure) void refresh({ reconcile: [key] })', to: '', says: /timed out waiting for the board to show the move/ }],
    run: async (h, how) => {
      const api = await h.start()
      await api.post('/v1/tickets/refresh?wait=true')
      h.w.jiraSaid.set(MOVES, { method: 'POST', lost: how })
      h.w.jiraSaid.set(STANDS, { status: 500, body: {} })
      await api.get('/v1/tickets')
      await api.post('/v1/tickets/refresh?wait=true')
      const r = await api.post('/v1/tickets/ENG-1/move?wait=true', { columnId: 's3' })
      assert.match(r.body.title ?? r.body.message, /ENG-1 may have moved to In Progress already/, `it was told as: ${r.body.title}`)
      await once(() => jiraGot(h, MOVES))
      await until('the board to show the move', async () => (await api.get('/v1/tickets')).body.tickets.find(x => x.key === 'ENG-1').column === 's3')
    },
  },
  {
    name: 'draft',
    says: 'is told as unknown, and stays a draft to check',
    silent: true,
    gaps: [{ file: '/clients/jira/jira-writer.ts', from: 'const isUnsure = isAsked && mayHaveWorked(e)', to: 'const isUnsure = false', says: /it was told as refused/ }],
    run: async (h, how) => {
      const api = await h.start()
      await api.patch('/v1/settings', { 'jira.fieldDefaults': ['customfield_10050=7'] })
      await api.post('/v1/tickets/refresh?wait=true')
      const { id } = (await api.call('POST', '/v1/tickets/session-drafts', { title: '[api] Limit the exports', body: 'As a user', fields: { type: 'Story' } }, asAgentOf(h.w))).body
      h.w.jiraSaid.set('/rest/api/2/issue', { method: 'POST', lost: how })
      await api.post(`/v1/tickets/drafts/${id}/file?wait=true`, { version: 1 })
      await once(() => jiraGot(h, '/rest/api/2/issue'))
      const draft = (await api.get(`/v1/tickets/drafts/${id}`)).body
      assert.deepEqual([draft.state, draft.refused?.by], ['refused', 'unsure'], 'it was told as refused')
    },
  },
]

/** @type {Case[]} */
export const UNANSWERED = SENT.flatMap(({ name, says, silent, gaps, run }) => [
  { name: `${name}-dropped`, says: `a ${name} whose connection drops once it is sent ${says}`, gaps, run: h => run(h, 'drop') },
  ...(silent ? [{ name: `${name}-silent`, says: `a ${name} that is sent and never answered ${says}`, isSlow: true, gaps: [], run: h => run(h, 'silence') }] : []),
])
