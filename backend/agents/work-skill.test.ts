import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Settings } from '../settings/catalog.ts'
import { launch, ticketSessionOf } from './launch.ts'
import { roleOfStart } from './roles.ts'
import { workSkill } from './work-skill.ts'

const values = (over: Record<string, unknown> = {}): Settings => ({ 'agents.skill': 'dominus:work', 'general.coder': 'claude', ...over }) as unknown as Settings
const world = (ids: string[] = [], plugin = true) => ({ plugin: () => plugin, skills: () => ids.map(id => ({ id, name: id, plugin: '' })) })
const rulesOf = (argv: string[]): string => argv[argv.indexOf('--append-system-prompt') + 1]

test('an agent gets the skill from Settings, or the one picked for it, or none', () => {
  assert.deepEqual(workSkill(values(), {}, world()), { skill: 'dominus:work' })
  assert.deepEqual(workSkill(values({ 'agents.skill': 'my-work' }), {}, world(['my-work'])), { skill: 'my-work' })
  assert.deepEqual(workSkill(values(), { asked: 'my-work' }, world(['my-work'])), { skill: 'my-work' })
  assert.deepEqual(workSkill(values(), { asked: '' }, world()), {})
})

test('a skill that is gone refuses the start, rather than starting an agent that skips its steps', () => {
  assert.match(workSkill(values({ 'agents.skill': 'my-work' }), {}, world()).refused ?? '', /my-work isn’t installed/)
})

test('no skill is named where it can’t be loaded: without the plugin, or in Antigravity', () => {
  assert.deepEqual(workSkill(values(), {}, world([], false)), {})
  assert.deepEqual(workSkill(values(), { coder: 'antigravity' }, world()), {})
  assert.deepEqual(workSkill(values({ 'general.coder': 'antigravity' }), {}, world()), {})
})

test('the skill is named in the rules, first, and the prompt stays as typed', () => {
  const { argv } = launch({ kind: 'task', cwd: '/p', prompt: 'why is <- here?', skill: 'my-work', worktree: true })
  assert.equal(argv.at(-1), 'why is <- here?')
  const rules = rulesOf(argv)
  assert.ok(rules.indexOf('load the my-work skill') > 0)
  assert.ok(rules.indexOf('load the my-work skill') < rules.indexOf('make your own worktree'))
  assert.ok(rulesOf(launch({ kind: 'task', cwd: '/p', blank: true, skill: 'my-work' }).argv).includes('load the my-work skill'), 'a session with no prompt gets it too')
  assert.ok(!rulesOf(launch({ kind: 'task', cwd: '/p', resume: 's1', skill: 'my-work' }).argv).includes('load the my-work skill'), 'a reopened one has it in its conversation')
  assert.ok(!rulesOf(launch({ kind: 'task', cwd: '/p', prompt: 'go' }).argv).includes('Skill tool'))
})

test('the work skill alone makes no ticket session: the facts do', () => {
  assert.equal(ticketSessionOf('/dominus:work fix the page'), null)
  assert.equal(roleOfStart('/dominus:work fix the page'), null)
  const facts = '/dominus:work https://x/browse/A-1\nTicket: A-1 (jira)\nRole: worker'
  assert.deepEqual(ticketSessionOf(facts), { role: 'work', key: 'A-1' })
  assert.equal(roleOfStart(facts), 'worker')
})
