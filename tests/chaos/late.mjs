import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { until } from '../e2e/ask.mjs'

/**
 * @typedef {import('./cases.mjs').Case} Case
 * @typedef {import('./cases.mjs').Harness} Harness
 */

const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/forge/${name}`, import.meta.url), 'utf8'))
const STANDS = '/issue/ENG-1?fields=assignee,status'
const TEAMMATE = { accountId: 'other-1', displayName: 'Robin Vale' }

/** @param {Harness} h @param {string} part @param {unknown} body */
function held(h, part, body) {
  /** @type {PromiseWithResolvers<void>} */
  const answer = Promise.withResolvers()
  /** @type {PromiseWithResolvers<void>} */
  const asked = Promise.withResolvers()
  h.w.jiraSaid.set(part, { body, after: answer.promise, asked: asked.resolve })
  return { asked: asked.promise, letGo: answer.resolve }
}

const issue = (key, summary) => ({ key, fields: { summary, status: { id: '1' }, issuetype: { name: 'Task' }, updated: '2026-11-22T10:00:00Z', assignee: null } })

/** @type {Case[]} */
export const LATE = [
  {
    name: 'late-board',
    says: 'tickets that come after another board was picked are dropped',
    gaps: [{ file: '/services/tickets/service.ts', from: 'r.value.id !== s.setup.board && tries < 3', to: 'false', says: /the other board’s tickets/ }],
    run: async h => {
      const api = await h.start()
      await api.post('/v1/tickets/refresh?wait=true')
      const old = held(h, '/sprint/8/issue', { issues: [issue('ENG-1', 'On the old board')], isLast: true })
      const reading = api.post('/v1/tickets/refresh?wait=true')
      await old.asked
      h.w.jiraSaid.set('/board/43/configuration', { body: { name: 'Billing', columnConfig: { columns: [{ name: 'To Do', statuses: [{ id: '1' }] }] } } })
      h.w.jiraSaid.set('/board/43/sprint?state=', { body: { values: [{ id: 9, name: 'Sprint 1', state: 'active' }] } })
      h.w.jiraSaid.set('/sprint/9/issue', { body: { issues: [issue('BIL-1', 'On the new board')], isLast: true } })
      const picking = api.put('/v1/tickets/board?wait=true', { boardId: '43', name: 'Billing', project: 'BIL' })
      await until('the pick to be saved', () => JSON.parse(readFileSync(h.env.AGENT_HUB_SETTINGS ?? '', 'utf8'))['jira.board'] === '43')
      old.letGo()
      await Promise.all([reading, picking])
      const { board, tickets } = (await api.get('/v1/tickets')).body
      assert.deepEqual([board.id, tickets.map(x => x.key)], ['43', ['BIL-1']], 'the other board’s tickets are shown')
    },
  },
  {
    name: 'late-checks',
    says: 'checks of an older commit that come after a new one are replaced by the new one’s',
    gaps: [{ file: '/services/monitors/model.ts', from: 'return next\n  }\n  return go', to: 'return now\n  }\n  return go', says: /the old commit’s checks/ }],
    run: async h => {
      const JOBS = 'glab/projects_11_pipelines_903_jobs.json'
      const url = '/platform/api/-/merge_requests/520'
      const LISTS = ['mine', 'assigned', 'review'].map(x => `glab/merge_requests_${x}.json`)
      const list = LISTS.find(x => fixture(x).some(mr => mr.iid === 520)) ?? ''
      h.w.forgeSays(`${JOBS}.hold`, '')
      const api = await h.start()
      const first = api.post('/v1/prs/refresh?wait=true')
      const said = join(h.w.root, 'forge-said', JOBS)
      await until('the old checks to be asked for', () => existsSync(`${said}.held`))
      const sha = 'f'.repeat(40)
      h.w.forgeSays(list, fixture(list).map(mr => (mr.iid === 520 ? { ...mr, sha, updated_at: '2026-11-20T11:00:00Z' } : mr)))
      const MR = 'glab/projects_11_merge_requests_520.json'
      h.w.forgeSays(MR, { ...fixture(MR), sha, head_pipeline: { id: 904, status: 'failed', ref: 'refs/merge-requests/520/head', sha, updated_at: '2026-11-20T11:00:00Z' } })
      h.w.forgeSays('glab/projects_11_pipelines_904_jobs.json', [{ id: 9041, name: 'lint', stage: 'test', status: 'failed', allow_failure: false }])
      const second = api.post('/v1/prs/refresh?wait=true')
      await api.snapshot()
      rmSync(`${said}.hold`)
      await Promise.all([first, second])
      const pr = (await api.get('/v1/prs')).body.prs.find(p => p.url.endsWith(url))
      assert.deepEqual([pr.pipeline.state, pr.pipeline.job], ['failed', 'lint'], 'the old commit’s checks are shown')
    },
  },
  {
    name: 'late-claim',
    says: 'a ticket a teammate took while Jira was slow to say who has it is left to them',
    gaps: [{ file: '/services/tickets/claim.ts', from: 'if (now.ok && d.now() - asked > STALE_MS) now = await standing(key)', to: '', says: /taken from a teammate/ }],
    run: async h => {
      const api = await h.start()
      await api.post('/v1/tickets/refresh?wait=true')
      const old = held(h, STANDS, { fields: { assignee: null, status: { id: '1' } } })
      const starting = api.post('/v1/tickets/ENG-1/agents?wait=true', { role: 'work' })
      await old.asked
      h.w.jiraSaid.set(STANDS, { body: { fields: { assignee: TEAMMATE, status: { id: '3' } } } })
      // ast-grep-ignore: fixed-wait
      await sleep(2200)
      old.letGo()
      const r = await starting
      assert.deepEqual(h.w.calls('jira-calls').filter(c => c.url.includes('/issue/ENG-1/')), [], 'it was taken from a teammate')
      assert.match(r.body.message, /Robin Vale has the ticket in Jira now/)
    },
  },
]
