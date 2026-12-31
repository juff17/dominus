import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
const { add, change } = await import('./store.ts')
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
const NO_FETCH = { 'worktree.fetch': false } as Settings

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
    settings: () => ({ ...NO_FETCH, ...over }),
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

const onAgy = (t: { after(fn: () => void): void }) => {
  set('general.coder', 'antigravity')
  t.after(() => void set('general.coder', 'claude'))
}

test('a hand-off to Antigravity, which makes no worktree itself, starts in one made for it', async t => {
  onAgy(t)
  const { w, git, spawned } = world(true)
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
})

test("a hand-off to Antigravity says so when the worktree can't be made", async t => {
  onAgy(t)
  const { w, spawned } = world(false)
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
