import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { launch } from '../../agents/launch.ts'
import type { Settings } from '../../settings/catalog.ts'
import { load, set } from '../../settings/settings.ts'
import { sessionSpec as specOf, taskSpec } from './new-agent.ts'

const root = mkdtempSync(join(tmpdir(), 'session-spec-'))
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
const repo = join(root, 'repo')
mkdirSync(join(repo, '.git'), { recursive: true })
const skills = { plugin: () => true, skills: () => [{ id: 'my-work', name: 'my-work', plugin: '' }] }
const sessionSpec = (v: Settings) => specOf(v, skills)
const values = (over: Partial<Settings>): Settings => ({ ...load(join(root, 'none.json')), ...over })

test('a new agent and a new session run in the coding agent in Settings, and a new agent in one picked for it', t => {
  t.after(() => void set('general.coder', 'claude'))
  for (const [inSettings, other] of [['claude', 'antigravity'], ['antigravity', 'claude']] as const) {
    set('general.coder', inSettings)
    const session = sessionSpec(values({ 'general.coder': inSettings }))
    assert.deepEqual([session.coder, session.skill], [inSettings, inSettings === 'claude' ? 'dominus:work' : undefined], 'Antigravity loads no skill by name')
    assert.equal(taskSpec({ folder: repo, prompt: 'go' }, skills).coder, inSettings)
    assert.equal(taskSpec({ folder: repo, prompt: 'go', coder: other }, skills).coder, other)
  }
})

test('a new session starts in the Default folder with New agent’s defaults, never in a worktree', () => {
  const v = values({ 'general.folder': repo, 'newAgent.task.model': 'haiku', 'newAgent.task.mode': 'plan', 'newAgent.task.effort': 'high', 'newAgent.task.branch': 'worktree' })
  assert.deepEqual(sessionSpec(v), { kind: 'task', blank: true, coder: 'claude', cwd: repo, model: 'haiku', mode: 'plan', effort: 'high', worktree: false, skill: 'dominus:work' })
})

test('a new session with no Default folder starts in the home folder', () => {
  assert.equal(sessionSpec(values({ 'general.folder': '' })).cwd, homedir())
})

test('a new session in a folder that does not exist is refused on the folder', () => {
  assert.throws(() => sessionSpec(values({ 'general.folder': join(root, 'gone') })), (e: { errors?: { field: string }[] }) => e.errors?.[0]?.field === 'folder')
})

test('a new session launches claude --bg with its options and no prompt', () => {
  const p = launch(sessionSpec(values({ 'general.folder': repo, 'newAgent.task.model': 'sonnet', 'newAgent.task.mode': 'default', 'newAgent.task.effort': 'default' })))
  assert.deepEqual(p.argv.slice(0, 4), ['claude', '--bg', '--model', 'sonnet'])
  assert.equal(p.argv.at(-2), '--settings')
  assert.equal(p.name, 'new-session')
})

test('New agent takes the skill in Settings, one picked for it, or none, and refuses one that is gone', () => {
  const ask = (over: object) => taskSpec({ folder: repo, prompt: 'go', coder: 'claude', ...over }, skills)
  assert.equal(ask({}).skill, 'dominus:work')
  assert.equal(ask({ skill: 'my-work' }).skill, 'my-work')
  assert.equal(ask({ skill: '' }).skill, undefined)
  assert.throws(() => ask({ skill: 'gone' }), (e: { errors?: { field: string }[] }) => e.errors?.[0]?.field === 'skill')
  assert.throws(() => sessionSpec(values({ 'general.folder': repo, 'agents.skill': 'gone' })), (e: { errors?: { field: string }[] }) => e.errors?.[0]?.field === 'skill')
})
