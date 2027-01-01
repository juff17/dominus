import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pullUrl } from '../../../tests/fixtures/names.ts'
import { follow } from './follow.ts'
import { type ProposeCx, ProposeError, type RunCx, type Stored } from './types.ts'

const ASKED = { prUrl: pullUrl(7), base: 'main', sha: 'abcdef1234', until: 'passes', branch: 'feat/ENG-9-x' }
const build = (more: object = {}) => follow.build({ ...ASKED, ...more }, { session: 's', pane: '', tmux: '' }, {} as ProposeCx)

test('a question to watch the base branch names the branch, the commit and when it ends', async () => {
  const p = await build()
  assert.deepEqual([p.kind, p.key, p.subject, p.action, p.detail, p.base, p.sha, p.pr.ref], ['follow', 'follow', 'ENG-9', 'Watch main', 'until it passes', 'main', 'abcdef1234', '#7'])
  assert.match(String(p.briefing), /merged as abcdef12\. .*on main until it passes\./)
  assert.equal(follow.isEditable, false)
  assert.deepEqual(await follow.run({ ...p, id: 'a', status: 'pending', at: 1, session: 's' } as Stored, {} as RunCx), { message: 'Its monitor watches main now' })
})

test('a base, commit or end that is not one is refused, and names its field', async () => {
  const bad = { base: ['', 'a b', 'x'.repeat(251), 1], sha: ['', 'abc', 'ABCDEF1', 'main'], until: ['', 'never', undefined] }
  const isRefused = (field: string) => (e: unknown) => e instanceof ProposeError && e.status === 422 && e.type === 'invalid' && e.field === field
  await Promise.all(Object.entries(bad).flatMap(([field, values]) => values.map(value => assert.rejects(build({ [field]: value }), isRefused(field), `${field} ${value}`))))
  const details = await Promise.all(['finishes', 'passes', 'fails'].map(async until => (await build({ until })).detail))
  assert.deepEqual(details, ['until it finishes', 'until it passes', 'until it fails or finishes'])
})
