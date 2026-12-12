import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'

import { type LaunchSpec, launch } from '../agents/launch.ts'
import { oneLine } from '../core/plain.ts'
import { GENERAL } from '../core/prompts/shared.ts'
import { AGENTS, type PromptId, bodyOf, compose, fileOf, instructions, promptsDir, resetPrompt, savePrompt, viewOf } from './prompts.ts'
import { handoffSpec } from '../services/todos/store.ts'

const GENERAL_LINE = oneLine(GENERAL)

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'prompts-'))
  process.env.AGENT_HUB_SETTINGS = join(dir, 'settings.json')
  process.env.AGENT_HUB_PROMPTS = join(dir, 'prompts')
})
const write = (id: PromptId, text: string) => {
  mkdirSync(promptsDir(), { recursive: true })
  writeFileSync(fileOf(id), text)
}

test('instructions leave out comments and blank space, and read as none when missing', () => {
  assert.equal(instructions('task'), '')
  write('task', '<!-- about this file -->\n\n  Be brief.\n<!-- more\nnotes -->\n')
  assert.equal(instructions('task'), 'Be brief.')
})

test('compose puts the hub’s words and your instructions in one paragraph before what you typed', () => {
  assert.equal(compose('task', ' fix the page\n'), 'fix the page', 'nothing to add: only what you typed')
  write('task', 'Run the tests.\n\nKeep it small.')
  assert.equal(compose('task', 'fix the page\n\nand the footer'), 'From the hub: Run the tests. Keep it small.\n\nMy prompt:\nfix the page\n\nand the footer')
  assert.equal(compose('task', 'x', ['Use a worktree.', false]), 'From the hub: Use a worktree. Run the tests. Keep it small.\n\nMy prompt:\nx')
  assert.equal(compose('todo-handoff', 'Fix it', ['About todo k2x.']), 'From the hub: About todo k2x.\n\nMy todo:\nFix it')
})

test('launch adds a task’s or a hand-off’s instructions after the general prompt, and only the general prompt to a monitor', () => {
  write('task', 'TASK RULES')
  write('todo-handoff', 'HANDOFF RULES')
  write('ticket', 'TICKET RULES')
  const task = launch({ kind: 'task', cwd: '/p', prompt: 'write docs' })
  assert.equal(task.argv!.at(-1), `From the hub: ${GENERAL_LINE} TASK RULES\n\nMy prompt:\nwrite docs`, 'your instructions come after the general prompt, so they can refine it')
  assert.equal(task.name, 'write-docs', 'the name comes from what you typed')
  const item = { id: 'k2x', title: 'Fix it', note: '', cat: 'bug', repo: 'dot', branch: '', root: '/r', worktree: '', cwd: '/r', created: 0, done: null }
  const handoff = launch(handoffSpec(item, {}, () => true)!)
  assert.match(handoff.argv!.at(-1)!, /^From the hub: Before anything else, make your own worktree [^\n]* Work on todo k2x [^\n]* Never add code comments[^\n]* HANDOFF RULES\n\nMy todo:\nFix it$/)
  assert.doesNotMatch(handoff.argv!.at(-1)!, /TASK RULES/, 'a hand-off isn’t a task from New agent')
  const ticket = launch({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] })
  assert.equal(ticket.argv!.at(-1), `/dominus:ticket-work https://x/browse/A-1\nFrom the hub: ${GENERAL_LINE} TICKET RULES`)
  assert.equal(launch({ kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' }).argv!.at(-1), `/dominus:pr-babysit https://x/pull/1\nFrom the hub: ${GENERAL_LINE}`)
  assert.equal(launch({ kind: 'monitor', skill: 'logs', cwd: '/p', target: 'docker logs api' }).argv!.at(-1), `/dominus:log-watcher watch docker logs api\nFrom the hub: ${GENERAL_LINE}`)
})

test('the general prompt is the built-in rule until you save your own, which every agent then gets instead', () => {
  assert.equal(bodyOf('general'), GENERAL, 'Settings opens it with the default text')
  assert.equal(bodyOf('task'), '', 'the others start blank')
  mkdirSync(promptsDir(), { recursive: true })
  writeFileSync(fileOf('general'), 'Keep diffs small.\n')
  const specs: LaunchSpec[] = [
    { kind: 'task', cwd: '/p', prompt: 'go' },
    { kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] },
    { kind: 'monitor', skill: 'pipe', cwd: '/p', target: 'https://x/actions/runs/1' },
  ]
  for (const spec of specs) {
    const told = launch(spec).argv.at(-1) ?? ''
    assert.match(told, /From the hub: Keep diffs small\./, spec.kind)
    assert.ok(!told.includes(GENERAL_LINE), spec.kind)
  }
  writeFileSync(fileOf('general'), '')
  assert.equal(launch({ kind: 'task', cwd: '/p', prompt: 'go' }).argv.at(-1), 'go', 'an emptied file sends nothing')
  assert.equal(launch({ kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' }).argv.at(-1), '/dominus:pr-babysit https://x/pull/1')
})

test('saving writes a file only when it differs from the default, and reset puts the default back', () => {
  assert.deepEqual(viewOf('task'), { id: 'task', path: fileOf('task'), body: '', default: '', custom: false })
  assert.equal(savePrompt('task', 'Run the tests.').custom, true)
  assert.equal(readFileSync(fileOf('task'), 'utf8'), 'Run the tests.')
  assert.equal(savePrompt('task', '').custom, false, 'a blank agent prompt is the default, so no file')
  assert.ok(!existsSync(fileOf('task')))
  assert.equal(savePrompt('general', '').custom, true, 'an emptied general prompt is a choice: it sends nothing')
  assert.equal(viewOf('general').body, '')
  const back = resetPrompt('general')
  assert.equal(back.custom, false)
  assert.equal(back.body, GENERAL)
  assert.equal(savePrompt('general', GENERAL).custom, false, 'the default text keeps following Dominus')
  assert.equal(resetPrompt('review').custom, false, 'reset with no file is fine')
})

test('install drops the blank prompt files older installs copied, and keeps every other file', () => {
  const dest = join(mkdtempSync(join(tmpdir(), 'config-')), 'dominus', 'prompts')
  mkdirSync(dest, { recursive: true })
  for (const id of AGENTS) writeFileSync(join(dest, `${id}.md`), '')
  writeFileSync(join(dest, 'ticket.md'), 'my ticket rules')
  writeFileSync(join(dest, 'general.md'), '')
  const lib = fileURLToPath(new URL('../bin/dominus-lib.sh', import.meta.url))
  const drop = () => execFileSync('bash', ['-c', 'source "$1"; drop_blank_prompts "$2"', 'bash', lib, dest], { encoding: 'utf8' }).trim()
  assert.equal(drop(), String(AGENTS.length - 1))
  assert.deepEqual(readdirSync(dest).sort(), ['general.md', 'ticket.md'], 'an emptied general prompt means send nothing, so it stays')
  assert.equal(drop(), '0')
})

test('your instructions live in the config folder, outside the repo', () => {
  delete process.env.AGENT_HUB_PROMPTS
  const saved = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = '/cfg'
  try {
    assert.equal(fileOf('ticket'), '/cfg/dominus/prompts/ticket.md')
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = saved
  }
})
