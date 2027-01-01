import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { MADE_WORKTREE, OWN_WORKTREE } from '../../../core/prompts/shared.ts'
import type { BgSpawn } from '../../../agents/launch.ts'
import type { Settings } from '../../../settings/catalog.ts'
import type { Item } from './store.ts'

const scratch = mkdtempSync(join(tmpdir(), 'todo-work-test-'))
process.env.TODO_FILE = join(scratch, 'todos.json')
process.env.AGENT_HUB_SETTINGS = join(scratch, 'settings.json')
const { todoServices } = await import('./work.ts')
const { FilingState, add, change, filingState, load } = await import('./store.ts')
const { set } = await import('../../../settings/settings.ts')
const { heldStarts } = await import('../../../agents/holds.ts')
const { starter } = await import('../../../agents/start.ts')
const { logger } = await import('../../../core/log.ts')

const svc = todoServices({ spawn: () => assert.fail('nothing runs'), kill: () => assert.fail('nothing is killed'), isFiler: () => false, settings: () => ({}) as Settings, start: () => assert.fail('nothing starts'), node: 'node', todoCli: 'dominus-todo' })

test('what a hand-off says once the agents start, or fail to', () => {
  const a = { title: 'One' }
  const b = { title: 'Two' }
  const said = (r: { tone: string; message: string }) => [r.tone, r.message]
  assert.deepEqual(said(svc.handoffResult([a], [])), ['ok', 'Handed to an agent in the background: One'])
  assert.deepEqual(said(svc.handoffResult([a, b], [])), ['ok', 'Handed 2 todos to agents in the background'])
  assert.deepEqual(said(svc.handoffResult([a], ['Two: dot is gone from disk'])), ['bad', 'Started 1; couldn’t start Two: dot is gone from disk'])
  assert.deepEqual(said(svc.handoffResult([], ['One: x', 'Two: y'])), ['bad', 'couldn’t start One: x; Two: y'])
  assert.deepEqual(said(svc.handoffResult([], [])), ['ok', 'Handed 0 todos to agents in the background'])
  assert.deepEqual(said(svc.handoffResult([a], [], new Error('EROFS'))), ['bad', 'EROFS'])
})

const checkout = realpathSync(mkdtempSync(join(scratch, 'repo-')))
mkdirSync(join(checkout, '.git'))
const item: Item = { id: 'abc1', title: 'Tidy the prompts', cat: 'task', note: '', created: 1, done: null, root: checkout, repo: 'dominus' }
const here = { folder: checkout, root: checkout, repo: 'dominus', worktree: '', branch: '' }
const SETTINGS = { 'worktree.fetch': false, 'general.coder': 'claude' } as Settings
const ON_AGY = { 'general.coder': 'antigravity', 'agents.skill': 'dominus:work' }

function world(gitOk: boolean, over: object = {}, answer = { out: 'backgrounded job-1\n', exit: 0 }) {
  const git: string[][] = []
  const spawned: { args: readonly string[]; cwd: string }[] = []
  const spawn: BgSpawn = (_cmd, args, opts) => {
    spawned.push({ args, cwd: opts.cwd })
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
    setImmediate(() => {
      child.stdout.emit('data', answer.out)
      child.emit('close', answer.exit)
    })
    return child as never
  }
  const w = todoServices({
    spawn: () => assert.fail('no filer runs'),
    start: starter({ spawn, claude: 'claude', log: logger('todo'), home: scratch }),
    kill: () => assert.fail('nothing is killed'),
    isFiler: () => false,
    settings: () => ({ ...SETTINGS, ...over }),
    skills: { plugin: () => true, skills: () => [] },
    node: 'node',
    todoCli: 'dominus-todo',
    run: async args => {
      git.push(args)
      if (args.includes('worktree')) return gitOk ? { ok: true, out: '', err: '', exit: 0 } : { ok: false, out: '', err: 'fatal: not allowed', exit: 128 }
      return { ok: true, out: '', err: '', exit: 0 }
    },
  })
  return { w, git, spawned }
}

test('a hand-off to Antigravity, which makes no worktree itself, starts in one made for it', async () => {
  const { w, git, spawned } = world(true, ON_AGY)
  const r = await w.handOffOne(item, here, { worktree: true, model: 'opus' })
  assert.equal(r.error, undefined)
  const add = git.find(a => a.includes('worktree'))
  assert.ok(add, 'a worktree is made')
  const path = add[add.indexOf('-b') + 2]
  assert.equal(dirname(path), join(checkout, '.claude', 'worktrees'))
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].cwd, path)
  const { args } = spawned[0]
  const prompt = args[args.indexOf('--append-system-prompt') + 1]
  assert.ok(prompt.includes(MADE_WORKTREE))
  assert.ok(!prompt.includes(OWN_WORKTREE))
  assert.doesNotMatch(prompt, /dominus:work skill/, 'Antigravity loads no skill by name')
})

test("a hand-off to Antigravity says so when the worktree can't be made", async () => {
  const { w, spawned } = world(false, ON_AGY)
  const r = await w.handOffOne(item, here, { worktree: true, model: 'opus' })
  assert.match(r.error ?? '', /Couldn’t make a worktree .*not allowed/)
  assert.equal(spawned.length, 0)
})

test('a hand-off held for an untrusted folder starts nothing once its todo is done', async () => {
  const { w, spawned } = world(true, {}, { out: 'Workspace not trusted. Run `claude` in /work once and accept the trust prompt, then retry.\n', exit: 1 })
  const left = add({ title: 'Tidy the notes', root: scratch, repo: 'none' })
  assert.ok(left)
  const r = await w.handOffOne(left, { folder: scratch, root: scratch, repo: 'none', worktree: '', branch: '' }, { worktree: false, model: 'opus' })
  assert.match(r.error ?? '', /doesn’t trust/)
  change(left.id, { done: Date.now() })
  assert.deepEqual(await heldStarts.startRest(scratch), { isOk: false, message: 'Tidy the notes is done or gone from the list, so no agent started on it' })
  assert.equal(spawned.length, 1)
})

test('a hand-off loads the Work skill, and is refused when that skill is gone', async () => {
  const works = world(true, { 'agents.skill': 'dominus:work' })
  assert.equal((await works.w.handOffOne(item, here, { worktree: true, model: 'opus' })).error, undefined)
  const { args } = works.spawned[0]
  assert.match(args[args.indexOf('--append-system-prompt') + 1], /load the dominus:work skill/)
  const gone = world(true, { 'agents.skill': 'my-work' })
  assert.match((await gone.w.handOffOne(item, here, { worktree: true, model: 'opus' })).error ?? '', /my-work isn’t installed/)
  assert.equal(gone.spawned.length, 0)
})

function filers() {
  const children: (EventEmitter & { args: readonly string[] })[] = []
  const w = todoServices({
    spawn: (_cmd, args) => {
      const child = Object.assign(new EventEmitter(), { args, unref: () => {} })
      children.push(child)
      return child as never
    },
    kill: () => assert.fail('nothing is killed'),
    isFiler: () => false,
    settings: () => ({ 'todo.filing.limit': 3 }) as Settings,
    start: () => assert.fail('no agent starts'),
    node: 'node',
    todoCli: 'dominus-todo',
  })
  const saved = (title: string) => load().filter(i => i.title === title)
  return { w, children, saved }
}

test('a message sent to Claude is on the list at once, and stays there as failed when its filer quits before it starts', async () => {
  const { w, children, saved } = filers()
  const words = 'the gizmo export drops its last row'
  assert.equal((await w.file(scratch, words)).tone, 'warn')
  const [sent] = saved(words)
  assert.ok(sent, 'the words are not on the list')
  assert.equal(filingState(sent), FilingState.Filing)
  assert.ok(!children[0].args.some(a => a.includes('gizmo')), 'the words are in the command, which is logged')
  children[0].emit('exit', 1, null)
  const [failed] = saved(words)
  assert.equal(filingState(failed), FilingState.Failed)
  assert.match(failed.filing?.error ?? '', /stopped before/)
  assert.equal(w.retry(failed).tone, 'warn')
  assert.deepEqual(children[1].args.slice(1), ['file', '--retry', failed.id])
})

test('a filer that took the message over settles it itself, and its end changes nothing', async () => {
  const { w, children, saved } = filers()
  const words = 'the widget list is slow'
  await w.file(scratch, words)
  const filing = { started: Date.now(), pid: process.pid }
  change(saved(words)[0].id, { filing })
  children[0].emit('exit', 1, null)
  assert.deepEqual(saved(words)[0].filing, filing)
})

test('a message whose filer can’t start at all is not left on the list, as the screen keeps its words', async () => {
  const w = todoServices({ spawn: () => { throw new Error('EAGAIN') }, kill: () => {}, isFiler: () => false, settings: () => ({}) as Settings, start: () => assert.fail('no agent starts'), node: 'node', todoCli: 'dominus-todo' })
  const r = await w.file(scratch, 'never sent')
  assert.deepEqual([r.isOk, /EAGAIN/.test(r.message)], [false, true])
  assert.equal(load().some(i => i.title === 'never sent'), false)
})

test('a message typed from a folder that is gone is filed from the default one', async () => {
  const { w, children, saved } = filers()
  const words = 'the worktree was deleted'
  await w.file(join(scratch, 'gone'), words)
  assert.equal(saved(words)[0].cwd, homedir())
  assert.equal(children.length, 1)
})

test('a picture that is gone is said before anything is sent', async () => {
  const { w, children, saved } = filers()
  const words = 'see [Image #1]'
  assert.equal((await w.file(scratch, words, [{ n: 1, path: join(scratch, 'gone.png') }])).isOk, false)
  assert.deepEqual([children.length, saved(words).length], [0, 0])
})

test('a todo finds its agent again once that is reopened under a new job', async () => {
  const { todoRoutes } = await import('./routes.ts')
  const handed = (jobId: string) => add({ title: `Handed to ${jobId}`, cat: 'task', root: checkout, repo: 'dominus', handoff: { name: 'tidy', where: 'bg', pane: '', at: 1, jobId } })?.id ?? ''
  const [mine, other] = [handed('job-old'), handed('job-else')]
  const jobOf = (id: string) => load().find(i => i.id === id)?.handoff?.jobId
  for (const on of todoRoutes({ log: logger('todo'), agents: () => [], state: () => null } as never, svc).on ?? []) on['agent reopened']?.({ id: 's-1', from: 'job-old', jobId: 'job-new' })
  assert.deepEqual([jobOf(mine), jobOf(other)], ['job-new', 'job-else'])
})
