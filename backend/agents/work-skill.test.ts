import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Settings } from '../settings/catalog.ts'
import { type TicketSpec, launch, ticketSessionOf } from './launch.ts'
import { roleOfStart } from './roles.ts'
import { workSkill } from './work-skill.ts'
import { launchSpec } from '../../tests/fixtures/launch-spec.ts'

const values = (over: Record<string, unknown> = {}): Settings => ({ 'agents.skill': 'dominus:work', 'general.coder': 'claude', ...over }) as unknown as Settings
const world = (ids: string[] = [], plugin = true) => ({ plugin: () => plugin, skills: () => ids.map(id => ({ id, name: id, plugin: '' })) })
const rulesOf = (argv: string[]): string => argv[argv.indexOf('--append-system-prompt') + 1]

test('an agent gets the skill from Settings, or the one picked for it, or none', () => {
  assert.deepEqual(workSkill(values(), { coder: 'claude' }, world()), { skill: 'dominus:work' })
  assert.deepEqual(workSkill(values({ 'agents.skill': 'my-work' }), { coder: 'claude' }, world(['my-work'])), { skill: 'my-work' })
  assert.deepEqual(workSkill(values(), { asked: 'my-work', coder: 'claude' }, world(['my-work'])), { skill: 'my-work' })
  assert.deepEqual(workSkill(values(), { asked: '', coder: 'claude' }, world()), {})
})

test('a skill that is gone refuses the start, rather than starting an agent that skips its steps', () => {
  assert.match(workSkill(values({ 'agents.skill': 'my-work' }), { coder: 'claude' }, world()).refused ?? '', /my-work isn’t installed/)
})

test('no skill is named where it can’t be loaded: without the plugin, or in Antigravity', () => {
  assert.deepEqual(workSkill(values(), { coder: 'claude' }, world([], false)), {})
  assert.deepEqual(workSkill(values(), { coder: 'antigravity' }, world()), {})
})

test('the skill is named in the rules, first, and the prompt stays as typed', () => {
  const { argv } = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'why is <- here?', skill: 'my-work', worktree: true }))
  assert.equal(argv.at(-1), 'why is <- here?')
  const rules = rulesOf(argv)
  assert.ok(rules.indexOf('load the my-work skill') > 0)
  assert.ok(rules.indexOf('load the my-work skill') < rules.indexOf('make your own worktree'))
  assert.ok(rulesOf(launch(launchSpec({ kind: 'task', cwd: '/p', blank: true, skill: 'my-work' })).argv).includes('load the my-work skill'), 'a session with no prompt gets it too')
  assert.ok(!rulesOf(launch(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', skill: 'my-work' })).argv).includes('load the my-work skill'), 'a reopened one has it in its conversation')
  assert.ok(!rulesOf(launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' })).argv).includes('Skill tool'))
})

test('a ticket’s worker and reviewer get their skill the same way, and its arguments in the first line', () => {
  const ticket = launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: ['Ticket: A-1 (jira)'] })
  const begun = (more: Partial<TicketSpec>) => {
    const { argv } = launch({ ...ticket, ...more })
    return [argv.at(-1), rulesOf(argv).match(/load the (\S+) skill .* that skill's arguments/)?.[1]]
  }
  assert.deepEqual(begun({}), ['https://x/browse/A-1\nTicket: A-1 (jira)', 'dominus:work'])
  assert.deepEqual(begun({ role: 'review', scope: 'test', fix: true }), ['https://x/browse/A-1 --test-only --fix\nTicket: A-1 (jira)', 'dominus:check'])
  assert.deepEqual(begun({ skill: 'my-work' }), ['https://x/browse/A-1\nTicket: A-1 (jira)', 'my-work'])
})

test('a ticket in Antigravity, which loads no skill by name, still starts with the command', () => {
  const ticket = launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [], coder: 'antigravity' })
  const { argv } = launch(ticket)
  assert.ok(argv.includes('/dominus:work https://x/browse/A-1'))
  assert.ok(!rulesOf(argv).includes('Skill tool'))
  assert.ok(launch({ ...ticket, role: 'review', skill: 'my-qa' }).argv.includes('/my-qa https://x/browse/A-1 --feedback'))
})

test('the work skill alone makes no ticket session: the facts do', () => {
  assert.equal(ticketSessionOf('/dominus:work fix the page'), null)
  assert.equal(roleOfStart('/dominus:work fix the page'), null)
  const facts = '/dominus:work https://x/browse/A-1\nTicket: A-1 (jira)\nRole: worker'
  assert.deepEqual(ticketSessionOf(facts), { role: 'work', key: 'A-1' })
  assert.equal(roleOfStart(facts), 'worker')
})
