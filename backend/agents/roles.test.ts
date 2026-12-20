import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { type LaunchSpec, Role, agentRole, launch } from './launch.ts'
import { jobFacts, jobRoles, resumedOfFlags, roleOf, roleOfFlags, roleOfStart } from './roles.ts'

const flagsOf = (spec: LaunchSpec): string[] => launch(spec).argv

test('every launch records the role it was started for', () => {
  const ticket = { cwd: '/p', url: 'https://x/browse/A-1', lines: [] }
  const cases: [LaunchSpec, string][] = [
    [{ kind: 'ticket', ...ticket }, 'worker'],
    [{ kind: 'ticket', ...ticket, role: Role.Review }, 'reviewer'],
    [{ kind: 'ticket', ...ticket, role: Role.Test }, 'tester'],
    [{ kind: 'draft', cwd: '/p', id: 'dabc1234', lines: [] }, 'writer'],
    [{ kind: 'task', cwd: '/p', prompt: 'tidy', agent: 'todo-handoff' }, 'todo'],
    [{ kind: 'task', cwd: '/p', prompt: 'go' }, 'new'],
    [{ kind: 'task', cwd: '/p', blank: true }, 'new'],
    [{ kind: 'monitor', cwd: '/p', skill: 'logs', target: 'docker logs api' }, 'monitor'],
  ]
  for (const [spec, role] of cases) {
    assert.equal(agentRole(spec), role, spec.kind)
    assert.equal(roleOfFlags(flagsOf(spec)), role, `${spec.kind} reads back from its flags`)
  }
})

test('a logs chat and a log watcher are tagged logs, and so is one started before the tag', () => {
  const logs = { cwd: '/p', name: 'local logs', gate: '/bin/dominus-logs-gate' }
  for (const role of ['chat', 'watcher'] as const) {
    const spec: LaunchSpec = { kind: 'logs', role, ...logs }
    assert.equal(agentRole(spec), 'logs')
    assert.equal(roleOfFlags(flagsOf(spec)), 'logs', role)
  }
  const old = { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: "'/bin/dominus-logs-gate' chat '' || exit 2" }] }] } }
  assert.equal(roleOfFlags(['--settings', JSON.stringify(old)]), 'logs')
  assert.equal(roleOfFlags(['--settings', JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'my-gate' }] }] } })]), null)
})

test('a reopened session keeps its old role, or none, unless it is a ticket’s', () => {
  assert.equal(agentRole({ kind: 'task', cwd: '/p', resume: 's1', label: 'todo' }), 'todo')
  assert.equal(agentRole({ kind: 'task', cwd: '/p', resume: 's1', label: null }), null)
  assert.equal(roleOfFlags(flagsOf({ kind: 'task', cwd: '/p', resume: 's1', label: null })), null)
  assert.equal(agentRole({ kind: 'task', cwd: '/p', resume: 's1', label: null, role: Role.Review, key: 'A-1' }), 'reviewer')
})

test('a session Dominus didn’t start takes the role its starting skill implies, and none without one', () => {
  assert.equal(roleOfStart('/dominus:review https://x/pull/1 --feedback'), 'reviewer')
  assert.equal(roleOfStart('/dominus:test https://x/browse/A-1'), 'tester')
  assert.equal(roleOfStart('/dominus:check https://x/pull/1 --fix'), 'reviewer', 'it reviews first')
  assert.equal(roleOfStart('/dominus:check https://x/pull/1 --test-only --fix'), 'tester')
  assert.equal(roleOfStart('/dominus:check https://x/pull/1\nleave out --test-only'), 'reviewer', 'a flag is on the first line')
  assert.equal(roleOfStart('/dominus:ticket-work https://x/browse/A-1\nTicket: A-1 (jira)'), 'worker')
  assert.equal(roleOfStart('/dominus:ticket-write write draft dabc1234'), 'writer')
  assert.equal(roleOfStart('/dominus:pipeline-watch https://x/-/pipelines/1'), 'monitor')
  assert.equal(roleOfStart('<command-name>/my-own:qa</command-name>\nRole: tester'), 'tester')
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
  write(flagsOf({ kind: 'task', cwd: '/p', prompt: 'go', agent: 'todo-handoff' }))
  const roles = jobRoles(root)
  assert.equal(roles('j1'), 'todo')
  write(['--settings', '{"env":{"DOMINUS_ROLE":"tester"}}'])
  assert.equal(roles('j1'), 'todo', 'a job’s role never changes, so it is read once')
  assert.equal(roles('gone'), null)
  assert.equal(roles(null), null)
  assert.equal(roleOfFlags(['--settings', '{"env":{"DOMINUS_ROLE":"boss"}}']), null)
  assert.equal(roleOfFlags(['--settings', 'not json']), null)
})

test('a reopened session records the session it resumes, and a fresh one records none', t => {
  assert.equal(resumedOfFlags(flagsOf({ kind: 'task', cwd: '/p', resume: 's1', label: null })), 's1')
  assert.equal(resumedOfFlags(flagsOf({ kind: 'task', cwd: '/p', resume: 's1', label: 'todo' })), 's1')
  assert.equal(resumedOfFlags(flagsOf({ kind: 'task', cwd: '/p', prompt: 'go' })), '')
  assert.equal(resumedOfFlags(flagsOf({ kind: 'task', cwd: '/p', blank: true })), '')
  const root = mkdtempSync(join(tmpdir(), 'roles-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'jobs', 'j2')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ respawnFlags: flagsOf({ kind: 'task', cwd: '/p', resume: 's1', label: 'todo' }) }))
  assert.deepEqual(jobFacts(root)('j2'), { role: 'todo', resumedFrom: 's1' })
  assert.deepEqual(jobFacts(root)('gone'), { role: null, resumedFrom: '' })
})
