import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent } from './classify.ts'
import { agentsIn } from './folders.ts'
import { sessionOf } from './owner.ts'

const agent = (id: string, more: Partial<Agent> = {}) => ({ id, pane: null, cwd: '/r/.claude/worktrees/fix', ...more }) as Agent

test('what an agent saved before a /clear is still its own, and an agent that runs under that id now comes first', () => {
  const cleared = agent('s-3', { formerIds: ['s-1', 's-2'] })
  const owner = (session: string, agents: Agent[]) => sessionOf({ claude_session: session }, agents)?.id
  assert.deepEqual(['s-1', 's-2', 's-3', 's-4', ''].map(id => owner(id, [agent('other'), cleared])), ['s-3', 's-3', 's-3', undefined, undefined])
  assert.equal(owner('s-1', [cleared, agent('s-1')]), 's-1')
})

test('an agent is not someone else in its own worktree because it was cleared', () => {
  const agents = [agent('s-2', { formerIds: ['s-1'] }), agent('other')]
  assert.deepEqual(agentsIn('/r/.claude/worktrees/fix', agents, 's-1').map(a => a.id), ['other'])
})
