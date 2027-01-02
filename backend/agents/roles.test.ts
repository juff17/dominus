import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { type LaunchSpec, Role, agentRole, launch } from './launch.ts'
import { jobFacts, jobRoles, resumedOfFlags, roleOf, roleOfFlags, roleOfStart } from './roles.ts'
import { launchSpec } from '../../tests/fixtures/launch-spec.ts'

const flagsOf = (spec: LaunchSpec): string[] => launch(spec).argv

test('every launch records the role it was started for', () => {
  const ticket = { cwd: '/p', url: 'https://x/browse/A-1', lines: [] }
  const cases: [LaunchSpec, string][] = [
    [launchSpec({ kind: 'ticket', ...ticket }), 'worker'],
    [launchSpec({ kind: 'ticket', ...ticket, role: Role.Review }), 'reviewer'],
    [launchSpec({ kind: 'draft', cwd: '/p', id: 'dabc1234', lines: [] }), 'writer'],
    [launchSpec({ kind: 'task', cwd: '/p', prompt: 'tidy', agent: 'todo-handoff' }), 'todo'],
    [launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' }), 'new'],
    [launchSpec({ kind: 'task', cwd: '/p', blank: true }), 'new'],
    [launchSpec({ kind: 'monitor', cwd: '/p', skill: 'logs', target: 'docker logs api' }), 'monitor'],
  ]
  for (const [spec, role] of cases) {
    assert.equal(agentRole(spec), role, spec.kind)
    assert.equal(roleOfFlags(flagsOf(spec)), role, `${spec.kind} reads back from its flags`)
  }
})

test('a logs chat and a log watcher are tagged logs, and so is one started before the tag', () => {
  const logs = { cwd: '/p', name: 'local logs', gate: '/bin/dominus-logs-gate' }
  for (const role of ['chat', 'watcher'] as const) {
    const spec: LaunchSpec = launchSpec({ kind: 'logs', role, ...logs })
    assert.equal(agentRole(spec), 'logs')
    assert.equal(roleOfFlags(flagsOf(spec)), 'logs', role)
  }
  const old = { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: "'/bin/dominus-logs-gate' chat '' || exit 2" }] }] } }
  assert.equal(roleOfFlags(['--settings', JSON.stringify(old)]), 'logs')
  assert.equal(roleOfFlags(['--settings', JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'my-gate' }] }] } })]), null)
})

test('a reopened session keeps its old role, or none, unless it is a ticket’s', () => {
  assert.equal(agentRole(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', label: 'todo' })), 'todo')
  assert.equal(agentRole(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', label: null })), null)
  assert.equal(roleOfFlags(flagsOf(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', label: null }))), null)
  assert.equal(agentRole(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', label: null, role: Role.Review, key: 'A-1' })), 'reviewer')
})

test('a session Dominus didn’t start takes the role its starting skill implies, and none without one', () => {
  assert.equal(roleOfStart('/dominus:review https://x/pull/1 --feedback'), 'reviewer')
  assert.equal(roleOfStart('/dominus:test https://x/browse/A-1'), 'reviewer')
  assert.equal(roleOfStart('/dominus:check https://x/pull/1 --fix'), 'reviewer')
  assert.equal(roleOfStart('/dominus:check https://x/pull/1 --test-only --fix'), 'reviewer', 'one reviewer does either half')
  assert.equal(roleOfStart('/dominus:ticket-work https://x/browse/A-1\nTicket: A-1 (jira)'), 'worker')
  assert.equal(roleOfStart('/dominus:ticket-write write draft dabc1234'), 'writer')
  assert.equal(roleOfStart('/dominus:pipeline-watch https://x/-/pipelines/1'), 'monitor')
  assert.equal(roleOfStart('<command-name>/my-own:qa</command-name>\nRole: reviewer'), 'reviewer')
  assert.equal(roleOfStart('<command-name>/my-own:qa</command-name>\nRole: tester'), null, 'the tester is gone')
  assert.equal(roleOfStart('fix the page'), null)
  assert.equal(roleOfStart('/review the diff'), null, 'only the hub’s own skills count')
  assert.equal(roleOfStart('/dominus:tests-for-x'), null)
  assert.equal(roleOf('todo', '/dominus:review x'), 'todo', 'what was recorded wins')
})

test('a job’s role is read once from its state file, and a missing one gives none', t => {
  const root = mkdtempSync(join(tmpdir(), 'roles-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'jobs', 'j1')
  mkdirSync(dir, { recursive: true })
  const write = (flags: unknown) => writeFileSync(join(dir, 'state.json'), JSON.stringify({ respawnFlags: flags }))
  write(flagsOf(launchSpec({ kind: 'task', cwd: '/p', prompt: 'go', agent: 'todo-handoff' })))
  const roles = jobRoles(root, join(root, 'hosted'))
  assert.equal(roles('j1'), 'todo')
  write(['--settings', '{"env":{"DOMINUS_ROLE":"reviewer"}}'])
  assert.equal(roles('j1'), 'todo', 'a job’s role never changes, so it is read once')
  assert.equal(roles('gone'), null)
  assert.equal(roles(null), null)
  assert.equal(roleOfFlags(['--settings', '{"env":{"DOMINUS_ROLE":"boss"}}']), null)
  assert.equal(roleOfFlags(['--settings', 'not json']), null)
})

test('a reopened session records the session it resumes, and a fresh one records none', t => {
  assert.equal(resumedOfFlags(flagsOf(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', label: null }))), 's1')
  assert.equal(resumedOfFlags(flagsOf(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', label: 'todo' }))), 's1')
  assert.equal(resumedOfFlags(flagsOf(launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' }))), '')
  assert.equal(resumedOfFlags(flagsOf(launchSpec({ kind: 'task', cwd: '/p', blank: true }))), '')
  const root = mkdtempSync(join(tmpdir(), 'roles-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'jobs', 'j2')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ respawnFlags: flagsOf(launchSpec({ kind: 'task', cwd: '/p', resume: 's1', label: 'todo' })) }))
  assert.deepEqual(jobFacts(root, join(root, 'hosted'))('j2'), { role: 'todo', resumedFrom: 's1' })
  assert.deepEqual(jobFacts(root, join(root, 'hosted'))('gone'), { role: null, resumedFrom: '' })
})

test('a hosted job’s role and resumed session come from its host record', t => {
  const root = mkdtempSync(join(tmpdir(), 'roles-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const record = (id: string, env: Record<string, string>) =>
    writeFileSync(join(root, `${id}.json`), JSON.stringify({ id, coder: 'claude', sessionId: `s-${id}`, cwd: '/p', program: 'claude', args: [], startedAt: 1, settings: JSON.stringify({ env }) }))
  record('h1', { DOMINUS_ROLE: 'logs' })
  record('h2', { DOMINUS_ROLE: 'todo', DOMINUS_RESUMED_FROM: 's1' })
  const facts = jobFacts(join(root, 'claude'), root)
  assert.deepEqual(facts('h1'), { role: 'logs', resumedFrom: '' })
  assert.deepEqual(facts('h2'), { role: 'todo', resumedFrom: 's1' })
})
