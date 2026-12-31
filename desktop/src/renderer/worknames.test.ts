import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Work } from '../../../backend/services/approvals/api.ts'
import { groupWork, namesOf, orderOf } from './worknames.ts'

const work = (w: Partial<Work>): Work => ({ repo: 'dominus', forge: 'github', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: '', ...w })
const mr42 = { ref: '#42', title: 'Clearer approval names', url: 'https://github.com/o/dominus/pull/42' }

test('the heading is the first name the work has in the chosen order, and the subtext the next one', () => {
  const full = work({ mr: mr42, ticket: 'AB-80', branch: 'AB-80-names' })
  assert.deepEqual(namesOf(full, ['mr', 'ticket', 'branch']), { name: '#42: Clearer approval names', sub: 'AB-80' })
  assert.deepEqual(namesOf(full, ['ticket', 'mr', 'branch']), { name: 'AB-80', sub: '#42: Clearer approval names' })
  assert.deepEqual(namesOf(full, ['branch', 'ticket', 'mr']), { name: 'AB-80-names', sub: 'AB-80' })
})

test('a GitHub PR is named #n and a GitLab MR !n, with or without a title', () => {
  const order = orderOf(undefined)
  assert.equal(namesOf(work({ mr: { ref: '#9', title: '', url: '' } }), order).name, '#9')
  assert.equal(namesOf(work({ forge: 'gitlab', mr: { ref: '!9', title: 'Retry payouts', url: '' } }), order).name, '!9: Retry payouts')
})

test('with no PR the ticket names the work, with no ticket the branch, and one name alone has no subtext', () => {
  const order = orderOf(undefined)
  assert.deepEqual(namesOf(work({ ticket: 'AB-81', branch: 'AB-81-group' }), order), { name: 'AB-81', sub: 'AB-81-group' })
  assert.deepEqual(namesOf(work({ branch: 'spike/ledger' }), order), { name: 'spike/ledger', sub: '' })
})

test('an order that is not a full set of the three names falls back to PR, ticket, branch', () => {
  assert.deepEqual(orderOf(['ticket', 'mr', 'branch']), ['ticket', 'mr', 'branch'])
  assert.deepEqual(orderOf(['ticket']), ['mr', 'ticket', 'branch'])
  assert.deepEqual(orderOf('mr'), ['mr', 'ticket', 'branch'])
})

test('proposals for one PR share a group across agents, and repos with no repo sort last', () => {
  const list = [
    { id: 'notice', agentId: null, work: work({ repo: '' }) },
    { id: 'push', agentId: 'ticket', work: work({ mr: mr42, branch: 'AB-80-names', ticket: 'AB-80', agent: 'ticket agent' }) },
    { id: 'retry', agentId: 'babysit', work: work({ mr: { ...mr42, title: '' }, agent: 'babysit' }) },
    { id: 'open', agentId: 'other', work: work({ branch: 'AB-81-group', ticket: 'AB-81' }) },
  ]
  const groups = groupWork(list, orderOf(undefined))
  assert.deepEqual(
    groups.map(g => [g.repo, g.items.map(i => [i.name, i.sub, i.rows.map(r => r.id)])]),
    [
      ['dominus', [['#42: Clearer approval names', 'AB-80', ['push', 'retry']], ['AB-81', 'AB-81-group', ['open']]]],
      ['', [['', '', ['notice']]]],
    ],
  )
})

test('a proposal from the branch before its PR was seen joins the PR group', () => {
  const list = [
    { id: 'push', agentId: 'a', work: work({ mr: mr42, branch: 'AB-80-names' }) },
    { id: 'early', agentId: 'a', work: work({ branch: 'AB-80-names', ticket: 'AB-80' }) },
  ]
  const [g] = groupWork(list, orderOf(undefined))
  assert.deepEqual(
    g.items.map(i => [i.name, i.sub, i.rows.map(r => r.id)]),
    [['#42: Clearer approval names', 'AB-80', ['push', 'early']]],
  )
})

test('work with no names at all is named by its agent', () => {
  const [g] = groupWork([{ id: 'x', agentId: 'a', work: work({ agent: 'log watcher' }) }], orderOf(undefined))
  assert.deepEqual([g.items[0].name, g.items[0].sub], ['log watcher', ''])
})
