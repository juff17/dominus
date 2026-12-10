import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'

import { type LaunchSpec, launch } from '../agents/launch.ts'
import { GENERAL } from '../core/prompts/shared.ts'
import { AGENTS, type PromptId, bodyOf, compose, fileOf, instructions, promptsDir } from './prompts.ts'
import { handoffSpec } from '../services/todos/store.ts'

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
  assert.equal(task.argv!.at(-1), `From the hub: ${GENERAL} TASK RULES\n\nMy prompt:\nwrite docs`, 'your instructions come after the general prompt, so they can refine it')
  assert.equal(task.name, 'write-docs', 'the name comes from what you typed')
  const item = { id: 'k2x', title: 'Fix it', note: '', cat: 'bug', repo: 'dot', branch: '', root: '/r', worktree: '', cwd: '/r', created: 0, done: null }
  const handoff = launch(handoffSpec(item, {}, () => true)!)
  assert.match(handoff.argv!.at(-1)!, /^From the hub: Before anything else, make your own worktree [^\n]* Work on todo k2x [^\n]* Never add code comments[^\n]* HANDOFF RULES\n\nMy todo:\nFix it$/)
  assert.doesNotMatch(handoff.argv!.at(-1)!, /TASK RULES/, 'a hand-off isn’t a task from New agent')
  const ticket = launch({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] })
  assert.equal(ticket.argv!.at(-1), `/dominus:ticket-work https://x/browse/A-1\nFrom the hub: ${GENERAL} TICKET RULES`)
  assert.equal(launch({ kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' }).argv!.at(-1), `/dominus:pr-babysit https://x/pull/1\nFrom the hub: ${GENERAL}`)
  assert.equal(launch({ kind: 'monitor', skill: 'logs', cwd: '/p', target: 'docker logs api' }).argv!.at(-1), `/dominus:log-watcher watch docker logs api\nFrom the hub: ${GENERAL}`)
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
    assert.ok(!told.includes(GENERAL), spec.kind)
  }
  writeFileSync(fileOf('general'), '')
  assert.equal(launch({ kind: 'task', cwd: '/p', prompt: 'go' }).argv.at(-1), 'go', 'an emptied file sends nothing')
  assert.equal(launch({ kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/pull/1' }).argv.at(-1), '/dominus:pr-babysit https://x/pull/1')
})

const REPO_PROMPTS = fileURLToPath(new URL('../prompts', import.meta.url))

test('the repo keeps an example for each agent’s instructions, with nothing to send', () => {
  for (const id of AGENTS) {
    const example = join(REPO_PROMPTS, `${id}.md.example`)
    assert.ok(existsSync(example), example)
    process.env.AGENT_HUB_PROMPTS = mkdtempSync(join(tmpdir(), 'prompts-'))
    writeFileSync(fileOf(id), readFileSync(example))
    assert.equal(instructions(id), '', `${id}.md.example is only a comment`)
  }
})

test('install copies the examples once to the config folder, leaving your own files alone', () => {
  const src = mkdtempSync(join(tmpdir(), 'prompts-'))
  const dest = join(mkdtempSync(join(tmpdir(), 'config-')), 'dominus', 'prompts')
  writeFileSync(join(src, 'task.md.example'), 'example task')
  writeFileSync(join(src, 'todo-handoff.md.example'), 'example hand-off')
  const lib = fileURLToPath(new URL('../bin/dominus-lib.sh', import.meta.url))
  const copy = () => execFileSync('bash', ['-c', 'source "$1"; copy_prompt_examples "$2" "$3"', 'bash', lib, src, dest])
  mkdirSync(dest, { recursive: true })
  writeFileSync(join(dest, 'todo-handoff.md'), 'mine')
  copy()
  assert.equal(readFileSync(join(dest, 'task.md'), 'utf8'), 'example task')
  assert.equal(readFileSync(join(dest, 'todo-handoff.md'), 'utf8'), 'mine')
  writeFileSync(join(dest, 'task.md'), 'edited')
  copy()
  assert.equal(readFileSync(join(dest, 'task.md'), 'utf8'), 'edited', 'a second install keeps your edits')
})

test('install copies the instructions an older install kept beside the examples, through a link too, and leaves them', () => {
  const repo = mkdtempSync(join(tmpdir(), 'prompts-'))
  const links = mkdtempSync(join(tmpdir(), 'links-'))
  const dest = join(mkdtempSync(join(tmpdir(), 'config-')), 'dominus', 'prompts')
  writeFileSync(join(repo, 'task.md'), 'my task rules')
  writeFileSync(join(links, 'task.md.example'), 'example task')
  symlinkSync(join(repo, 'task.md'), join(links, 'task.md'))
  const lib = fileURLToPath(new URL('../bin/dominus-lib.sh', import.meta.url))
  execFileSync('bash', ['-c', 'source "$1"; copy_prompt_examples "$2" "$3"', 'bash', lib, links, dest])
  assert.equal(readFileSync(join(dest, 'task.md'), 'utf8'), 'my task rules')
  assert.equal(readFileSync(join(repo, 'task.md'), 'utf8'), 'my task rules', 'copied, never moved: an install with another HOME must not take it')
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
