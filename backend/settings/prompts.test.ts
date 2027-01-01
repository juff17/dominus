import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'

import { type LaunchSpec, launch } from '../agents/launch.ts'
import { DOMINUS, GENERAL, SKILL_ARGS, workSkillLine } from '../core/prompts/shared.ts'
import { PromptId, bodyOf, fileOf, instructions, promptsDir, resetPrompt, savePrompt, systemPrompt, typedPart, viewOf } from './prompts.ts'
import { handoffSpec } from '../services/workspace/todos/store.ts'
import { launchSpec } from '../../tests/fixtures/launch-spec.ts'

const systemOf = (argv: readonly string[]): string => (argv.includes('--append-system-prompt') ? argv[argv.indexOf('--append-system-prompt') + 1] : '')

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'prompts-'))
  process.env.AGENT_HUB_SETTINGS = join(dir, 'settings.json')
  process.env.AGENT_HUB_PROMPTS = join(dir, 'prompts')
})
const WORK_LINE = `${workSkillLine('dominus:work')} ${SKILL_ARGS}`
const write = (id: PromptId, text: string) => {
  mkdirSync(promptsDir(), { recursive: true })
  writeFileSync(fileOf(id), text)
}

test('instructions leave out comments and blank space, and read as none when missing', () => {
  assert.equal(instructions('task'), '')
  write('task', '<!-- about this file -->\n\n  Be brief.\n<!-- more\nnotes -->\n')
  assert.equal(instructions('task'), 'Be brief.')
})

test('the system prompt says Dominus started the session, then gives each rule its own paragraph', () => {
  assert.equal(systemPrompt([]), DOMINUS)
  assert.equal(systemPrompt(['Use a worktree.', false, '', 'Run the tests.\n\nKeep it small.']), `${DOMINUS}\n\nUse a worktree.\n\nRun the tests.\n\nKeep it small.`)
})

test('launch gives every kind of agent its own instructions in the system prompt', () => {
  write('task', 'TASK RULES')
  write('todo-handoff', 'HANDOFF RULES')
  write('ticket', 'TICKET RULES')
  const task = launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'write docs' }))
  assert.equal(task.argv.at(-1), 'write docs', 'only what you typed')
  assert.equal(systemOf(task.argv), `${DOMINUS}\n\n${GENERAL}\n\nTASK RULES`, 'your instructions come after the general prompt, so they can refine it')
  assert.equal(task.name, 'write-docs', 'the name comes from what you typed')
  const item = { id: 'k2x', title: 'Fix it', note: '', cat: 'bug', repo: 'dot', branch: '', root: '/r', worktree: '', cwd: '/r', created: 0, done: null }
  const handoff = launch(handoffSpec(item, { coder: 'claude' }, () => true)!)
  assert.match(handoff.argv.at(-1)!, /^Fix it\n\nThis is todo k2x from my todo list, a bug in dot\. [^\n]*finish_todo, ids \["k2x"\]\.$/)
  assert.match(systemOf(handoff.argv), /make your own worktree [\s\S]*todo's id, k2x[\s\S]*Never add code comments[\s\S]*\n\nHANDOFF RULES$/)
  assert.doesNotMatch(systemOf(handoff.argv), /TASK RULES/, 'a hand-off isn’t a task from New agent')
  const ticket = launch(launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] }))
  assert.equal(ticket.argv.at(-1), 'https://x/browse/A-1')
  assert.equal(systemOf(ticket.argv), `${DOMINUS}\n\n${WORK_LINE}\n\n${GENERAL}\n\nTICKET RULES`)
  for (const [skill, target, prompt] of [['pr', 'https://x/pull/1', '/dominus:pr-babysit https://x/pull/1'], ['logs', 'docker logs api', '/dominus:log-watcher watch docker logs api']] as const) {
    const { argv } = launch(launchSpec({ kind: 'monitor', skill, cwd: '/p', target }))
    assert.deepEqual([argv.at(-1), systemOf(argv)], [prompt, `${DOMINUS}\n\n${GENERAL}`])
  }
})

test('a new session and one reopened from History get the same rules as a task, with no prompt', () => {
  write('task', 'TASK RULES')
  for (const how of [{ blank: true }, { resume: 'sess-1' }]) {
    const open = launch(launchSpec({ kind: 'task', cwd: '/p', ...how }))
    assert.equal(systemOf(open.argv), `${DOMINUS}\n\n${GENERAL}\n\nTASK RULES`)
    assert.equal(open.argv.at(-2), '--settings', 'no prompt follows the options')
  }
})

test('the general prompt is the built-in rule until you save your own, which every agent then gets instead', () => {
  assert.equal(bodyOf('general'), GENERAL, 'Settings opens it with the default text')
  assert.equal(bodyOf('task'), '', 'the others start blank')
  mkdirSync(promptsDir(), { recursive: true })
  writeFileSync(fileOf('general'), 'Keep diffs small.\n')
  const specs: LaunchSpec[] = [
    launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' }),
    launchSpec({ kind: 'ticket', cwd: '/p', url: 'https://x/browse/A-1', lines: [] }),
    launchSpec({ kind: 'monitor', skill: 'pr', cwd: '/p', target: 'https://x/actions/runs/1' }),
  ]
  for (const spec of specs) {
    const { argv } = launch(spec)
    assert.equal(systemOf(argv), `${DOMINUS}\n\n${spec.kind === 'ticket' ? `${WORK_LINE}\n\n` : ''}Keep diffs small.`, spec.kind)
  }
  writeFileSync(fileOf('general'), '')
  assert.equal(systemOf(launch(launchSpec({ kind: 'task', cwd: '/p', prompt: 'go' })).argv), DOMINUS, 'an emptied file sends nothing of its own')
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
  const copied = Object.values(PromptId).filter(id => id !== 'logs')
  for (const id of copied) writeFileSync(join(dest, `${id}.md`), '')
  writeFileSync(join(dest, 'ticket.md'), 'my ticket rules')
  writeFileSync(join(dest, 'general.md'), '')
  const lib = fileURLToPath(new URL('../bin/dominus-lib.sh', import.meta.url))
  const drop = () => execFileSync('bash', ['-c', 'source "$1"; drop_blank_prompts "$2"', 'bash', lib, dest], { encoding: 'utf8' }).trim()
  assert.equal(drop(), String(copied.length - 1))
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

test('typedPart strips the From the hub: header older sessions began with, so they keep their titles, and leaves other text alone', () => {
  const why = 'typedPart no longer strips the From the hub: header. Sessions started before the rules moved to the system prompt still begin with it, and keep their titles only while it is stripped.'
  assert.equal(typedPart('From the hub: Before anything else, make a worktree.\n\nMy prompt:\nfix the page'), 'fix the page', why)
  assert.equal(typedPart('From the hub: only hub text'), '', why)
  assert.equal(typedPart('fix the page\n\nMy prompt:\nand more'), 'fix the page\n\nMy prompt:\nand more')
  assert.equal(typedPart(undefined), '')
})
