import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'

import { launch } from '../../../agents/launch.ts'
import { chosenFolderSetting } from '../../../settings/settings.ts'
import { FILING_TIMEOUT_MS, type Here, type Item, type NewItem, INSTALLED_CLI, KEEP_DONE_MS, STALE_LOCK_MS, add, age, change, filerAlive, filerMessage, filingState, fill, find, handoffHere, handoffPlace, handoffSpec, inGit, knownRepos, moveOldStore, load, newId, prune, remove, removeIf, replaceFiling, repoOf, update } from './store.ts'
import { category, taskType } from './words.ts'
import { REPO_NAME } from '../../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'
process.env.AGENT_HUB_PROMPTS = '/nonexistent/agent-hub/prompts'

const now = new Date(2026, 10, 7, 15, 0).getTime()
const item = (id: string, cat: string, root: string, created: number, done: number | null = null): Item => ({ id, cat, root, repo: root.split('/').pop() ?? '', title: id, created, done, note: '' })

test('categories by name, alias or unique prefix', () => {
  assert.equal(category('bug'), 'bug')
  assert.equal(category('Feat'), 'feature')
  assert.equal(category('fix'), 'bug')
  assert.equal(category('fo'), 'follow-up')
  assert.equal(category('q'), 'question')
  assert.equal(category('misc'), 'other')
  assert.equal(category('o'), 'other')
  assert.equal(category('nope'), undefined)
  assert.equal(category(''), undefined)
})

test('types by name, alias or unique prefix, and none clears one', () => {
  assert.equal(taskType('research'), 'research')
  assert.equal(taskType('Res'), 'research')
  assert.equal(taskType('rev'), 'review')
  assert.equal(taskType('r'), undefined)
  assert.equal(taskType('de'), 'decide')
  assert.equal(taskType('do'), 'action')
  assert.equal(taskType('ch'), 'chore')
  assert.equal(taskType('none'), null)
  assert.equal(taskType('nope'), undefined)
  assert.equal(taskType(''), undefined)
})

test('a folder outside any repo is labelled none', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todo-norepo-'))
  assert.deepEqual(await repoOf(dir), { root: dir, repo: 'none', worktree: '', branch: '' })
})

test('ids are new and lengthen once short ones run out', () => {
  const items = [{ id: '000' }]
  let calls = 0
  const stuck = () => (calls++ < 60 ? 0 : 0.5)
  assert.equal(newId(items, stuck).length, 4)
  assert.match(newId([]), /^[0-9a-z]{3}$/)
})

test('find takes a unique start of an id', () => {
  const items = [{ id: 'abc' }, { id: 'abd' }, { id: 'xyz' }]
  assert.equal(find(items, 'x')?.id, 'xyz')
  assert.equal(find(items, 'ab'), undefined)
  assert.equal(find(items, 'abd')?.id, 'abd')
})

test('ages read in minutes, hours, then days', () => {
  assert.equal(age(59 * 60000), '59m')
  assert.equal(age(2 * 3600000), '2h')
  assert.equal(age(50 * 3600000), '2d')
  assert.equal(age(-5), '0m')
})

test('done items older than a week are dropped', () => {
  const items = [item('a', 'bug', '/r', 0, now - KEEP_DONE_MS - 1), item('b', 'bug', '/r', 0, now - 1000), item('c', 'bug', '/r', 0)]
  assert.deepEqual(prune(items, now, KEEP_DONE_MS).map(i => i.id), ['b', 'c'])
})

test('the store adds, changes and removes one item, and leaves the others', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'todo-')), 'todos.json')
  const first = add({ title: 'One', root: '/r' } as NewItem, file)!
  const second = add({ title: 'Two', cat: 'bug', root: '/r' } as NewItem, file)!
  assert.equal(first.cat, 'follow-up')
  assert.notEqual(first.id, second.id)
  const done = Date.now()
  assert.equal(change(second.id, { done }, file)?.done, done)
  assert.equal(change('missing', { done: 5 }, file), undefined)
  assert.equal(remove(first.id, file)?.title, 'One')
  assert.deepEqual(load(file).map(i => [i.title, i.done]), [['Two', done]])
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).v, 1)
  assert.deepEqual(load(join(file, '..', 'none.json')), [])
})

test('a change made through update() runs while the store’s lock is held', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'todo-')), 'todos.json')
  const held = update(items => ({ items, value: existsSync(`${file}.lock`) }), file)
  assert.equal(held, true, 'Change the todo list only through update(), under its lock. dominusd and every dominus-todo process write this one file, and a read, change and write without the lock loses the other’s change.')
  assert.ok(!existsSync(`${file}.lock`), 'the lock is let go once the change is written')
})

test('a file that parses but isn’t a todo list this version reads is refused, never written over', () => {
  for (const body of ['[]', '{"items": null}', '{"items": {}}', '{"v": 2, "items": []}']) {
    const file = join(mkdtempSync(join(tmpdir(), 'todo-')), 'todos.json')
    writeFileSync(file, body)
    assert.throws(() => add({ title: 'One', root: '/r' } as NewItem, file), /todo/i, body)
    assert.equal(readFileSync(file, 'utf8'), body, `${body} is left as it was`)
  }
})

test('a lock left by a writer that just died is waited out, not reported as locked', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'todo-')), 'todos.json')
  const lock = `${file}.lock`
  mkdirSync(lock)
  const died = (Date.now() - STALE_LOCK_MS + 300) / 1000
  utimesSync(lock, died, died)
  assert.equal(add({ title: 'After', root: '/r' } as NewItem, file)?.title, 'After')
  assert.ok(!existsSync(lock))
})

test('a filing fails on an error, or once it has run too long', () => {
  assert.equal(filingState({ id: 'a' } as Partial<Item>, now), '')
  assert.equal(filingState({ filing: { started: now - 1000 } }, now), 'filing')
  assert.equal(filingState({ filing: { started: now - 1000, error: 'claude exited' } }, now), 'failed')
  assert.equal(filingState({ filing: { started: now - FILING_TIMEOUT_MS - 1 } }, now, FILING_TIMEOUT_MS), 'failed')
  assert.equal(filingState({ filing: { started: now + 3_600_000 } }, now, FILING_TIMEOUT_MS), 'failed', 'the clock was set back')
  const late = { filing: { started: now - FILING_TIMEOUT_MS - 1, pid: 4321 } }
  assert.equal(filingState(late, now, FILING_TIMEOUT_MS, () => true), 'filing')
  assert.equal(filingState(late, now, FILING_TIMEOUT_MS, () => false), 'failed')
  assert.equal(filingState({ filing: { started: now - 1000, pid: 4321 } }, now, FILING_TIMEOUT_MS, () => false), 'failed')
  assert.equal(filingState({ filing: { ...late.filing, error: 'no' } }, now, FILING_TIMEOUT_MS, () => true), 'failed')
})

test('a filer is alive while its pid is still dominus-todo file', () => {
  const cmdline = (argv: string[]) => () => argv.join(' ')
  assert.equal(filerAlive(4321, cmdline(['/usr/bin/node', '/home/u/.local/share/dominus/backend/bin/dominus-todo', 'file', '--retry', 'a1b', ''])), true)
  assert.equal(filerAlive(4321, cmdline(['/usr/bin/node', '/home/u/.local/share/dominus/backend/bin/dominus-todo', 'add', '--filing', 'a1b', ''])), false)
  assert.equal(filerAlive(4321, cmdline(['-zsh', ''])), false, 'a pid reused by something else')
  const gone = () => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }
  assert.equal(filerAlive(4321, gone), false)
  assert.equal(filerAlive(undefined), false)
})

test('removeIf takes only the exact id, and only while `which` holds', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'todo-')), 'todos.json')
  const real = add({ title: 'Real', root: '/r', repo: 'r' }, file)!
  const filing = add({ title: 'msg', root: '/r', repo: 'r', filing: { started: now } }, file)!
  assert.equal(removeIf(real.id.slice(0, 2), () => true, file), undefined, 'no prefix match')
  assert.equal(removeIf(real.id, i => !!i.filing, file), undefined, 'a drop never takes a real todo')
  assert.equal(removeIf(filing.id, i => !!i.filing, file)?.id, filing.id)
  assert.deepEqual(load(file).map(i => i.id), [real.id])
})

test('replaceFiling fills a filing, or the todo it was filed as meanwhile', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'todo-')), 'todos.json')
  const one = add({ title: 'msg', root: '/r', repo: 'r', filing: { started: now, error: 'no' } }, file)!
  const replaced = replaceFiling(one.id, { title: 'By hand', by: 'you' }, file)!
  assert.equal(replaced.title, 'By hand')
  assert.equal('filing' in load(file)[0], false)
  assert.equal(replaceFiling(one.id, { title: 'Again' }, file)?.title, 'Again', 'already filed: that todo takes it')
  assert.equal(load(file).length, 1)
  assert.equal(replaceFiling('missing', { title: 'x' }, file), undefined)
})

test('fill turns a filing item into a real one, once', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'todo-')), 'todos.json')
  const plain = add({ title: 'Plain', root: '/r' } as NewItem, file)!
  const placeholder = add({ title: 'ctrl shift b goes to peek', root: '/r', repo: 'r', filing: { started: now } }, file)!
  const filled = fill(placeholder.id, { title: 'Ctrl+Shift+B should open the Board', cat: 'bug', note: 'n', by: 'claude' }, file)!
  assert.equal(filled.id, placeholder.id)
  assert.equal(filled.repo, 'r')
  assert.equal('filing' in load(file).find(i => i.id === placeholder.id)!, false)
  assert.equal(fill(placeholder.id, { title: 'again' }, file), undefined)
  assert.equal(fill(plain.id, { title: 'not filing' }, file), undefined)
  assert.equal(fill('missing', { title: 'x' }, file), undefined)
})

test('the filer knows the listed repos and the git repos beside them', () => {
  const tree: Record<string, string[]> = { '/p': ['dot', 'jigsaw', 'notes'], '/w': ['solo'] }
  const gits = new Set(['/p/dot/.git', '/p/jigsaw/.git', '/w/solo/.git'])
  const opts = { exists: (path: string) => gits.has(path), list: (dir: string) => tree[dir] ?? [] }
  const items = [
    { repo: 'dot', root: '/p/dot' },
    { repo: 'dot', root: '/p/dot' },
    { repo: 'none', root: '/p/notes' },
    { repo: 'solo', root: '/w/solo' },
  ]
  assert.deepEqual(knownRepos(items, opts), [
    { repo: 'dot', root: '/p/dot' },
    { repo: 'jigsaw', root: '/p/jigsaw' },
    { repo: 'solo', root: '/w/solo' },
  ])
  assert.deepEqual(knownRepos([], opts), [])
})

const systemOf = (argv: readonly string[]): string => (argv.includes('--append-system-prompt') ? argv[argv.indexOf('--append-system-prompt') + 1] : '')

test('a hand-off starts one task agent per item, in its repo', () => {
  const it = { id: 'k2x', title: 'Make todo edit show title and notes', cat: 'feature', repo: 'dot', root: '/r/dot', worktree: '/r/dot/.claude/worktrees/w', cwd: '/r/dot/.claude/worktrees/w', branch: 'wt', note: 'Show every\nfield.' } as Item
  const all = () => true
  const spec = handoffSpec(it, { coder: 'claude' }, all)!
  assert.equal(spec.cwd, '/r/dot', 'a worktree agent starts from the main checkout')
  assert.equal(spec.name, 'make-todo-edit-show-k2x')
  const long = (id: string, where: string) => handoffSpec({ ...it, id, title: `Investigate authentication middleware timeouts on ${where}` }, { coder: 'claude' }, all)!.name
  assert.equal(long('k2x', 'staging'), 'investigate-authentication-middlewar-k2x')
  assert.notEqual(long('k2x', 'staging'), long('p7q', 'prod'))
  assert.equal(spec.prompt, 'Make todo edit show title and notes\n\nShow every\nfield.', 'the todo as written')
  assert.deepEqual(spec.hub, [
    "End the worktree's name with the todo's id, k2x.",
    'When the work is ready, commit it in the worktree, propose opening a PR for its branch with the dominus MCP tool propose_open, then tell the user. Never merge it into main yourself, and never remove the worktree.',
  ])
  assert.equal(spec.note, 'This is todo k2x from my todo list, a feature in dot, added on wt. Once it\'s finished, mark it done with the dominus MCP tool finish_todo, ids ["k2x"].')
  assert.deepEqual(launch(spec).argv.slice(2, 8), ['--model', 'opus', '--permission-mode', 'auto', '--effort', 'medium'])
  assert.match(systemOf(launch(spec).argv), /EnterWorktree/, 'the agent makes and names its worktree')
  assert.equal(handoffSpec(it, { coder: 'claude', worktree: false }, all)!.cwd, '/r/dot/.claude/worktrees/w', 'on the current branch, where it was added')
  assert.doesNotMatch(handoffSpec(it, { coder: 'claude', worktree: false }, all)!.hub!.join(' '), /remove the worktree/, 'no cleanup offer without a worktree of its own')
  assert.match(handoffSpec(it, { coder: 'claude', merge: 'ask' }, all)!.hub!.join(' '), /ask the user whether to merge it; never merge unasked/, 'Settings can have it ask to merge')
  assert.match(handoffSpec(it, { coder: 'claude', merge: 'never' }, all)!.hub!.join(' '), /never merge it, the user merges it/, 'Settings can rule merging out')
  assert.equal(handoffSpec(it, { coder: 'claude', worktree: false }, d => d === '/r/dot')!.cwd, '/r/dot', 'falls back when its worktree is gone')
  assert.equal(handoffSpec(it, { coder: 'claude' }, () => false), undefined)
  const loose = handoffSpec({ ...it, repo: 'none', root: '/r/pix', worktree: '', cwd: '/r/pix' }, { coder: 'claude' }, all)!
  assert.equal(loose.worktree, false, 'no worktree outside git')
  assert.equal(inGit({ repo: 'none', root: '/r/pix' }, all), false)
  assert.equal(inGit(it, all), true)
  assert.doesNotMatch(systemOf(launch(loose).argv), /EnterWorktree|worktree's name/)
  assert.equal(handoffSpec(it, { coder: 'claude' }, d => d !== '/r/dot/.git')!.worktree, false, 'nor in a folder git no longer tracks')
  const bg = launch(handoffSpec({ ...it, note: '' }, { coder: 'claude', model: 'sonnet' }, all)!)
  assert.deepEqual([bg.argv.slice(0, 2), bg.name], [['claude', '--bg'], 'make-todo-edit-show-k2x'])
  assert.match(bg.argv.at(-1)!, /^Make todo edit show title and notes\n\nThis is todo k2x [^\n]*$/, 'no paragraph for a missing note')
})

test('an item outside git is handed off in the folder chosen for it', () => {
  const all = () => true
  const loose = { id: 'xp9', title: 'Show task type', cat: 'feature', repo: 'none', root: '/r/pix', worktree: '', cwd: '/r/pix', branch: '' } as Item
  const dot = { folder: '/r/dot/.claude/worktrees/w', root: '/r/dot', repo: 'dot', worktree: '/r/dot/.claude/worktrees/w', branch: 'wt' }
  const placed = handoffPlace(loose, dot, all)
  assert.equal(handoffSpec(placed, { coder: 'claude' }, all)!.cwd, '/r/dot', 'a worktree from the open repo')
  assert.equal(handoffSpec(placed, { coder: 'claude', worktree: false }, all)!.cwd, '/r/dot/.claude/worktrees/w', 'or the open worktree itself')
  assert.equal(handoffSpec(placed, { coder: 'claude' }, all)!.note?.split('. ')[0], 'This is todo xp9 from my todo list, a feature in dot', 'no branch it was never added on')
  const plain = handoffPlace(loose, { folder: '/home/me/notes', root: '/home/me/notes', repo: 'none', worktree: '', branch: '' }, all)
  assert.deepEqual([plain.cwd, inGit(plain, all)], ['/home/me/notes', false], 'an open folder outside git, as it is')
  const own = { ...loose, repo: REPO_NAME, root: '/r/gizmo', cwd: '/r/gizmo' }
  assert.equal(handoffPlace(own, dot, all), own, 'an item in git keeps its repo')
  assert.equal(handoffPlace(loose, { folder: '' } as Here, all), loose, 'nothing open: its own folder')
})

test('a hand-off sends todos without a repo to the Default repo, else the open folder', async () => {
  const here = { folder: '/open', root: '/open', repo: 'none', worktree: '', branch: '' }
  assert.equal(await handoffHere(here, ''), here, 'none set: the open folder')
  assert.equal(await handoffHere(here, chosenFolderSetting({} as Parameters<typeof chosenFolderSetting>[0])), here, 'as the callers read an unset Default folder: not home')
  assert.equal(await handoffHere(here, '/no/such/folder', () => false), here, 'gone from disk: the open folder')
  const dot = import.meta.dirname
  const at = await handoffHere(here, dot)
  assert.equal(at.folder, dot)
  assert.equal(at.repo, basename(at.root), 'with its repo, as repoOf has it')
  assert.notEqual(at.repo, 'none')
})

test('the filer is sent the todo skill with the filing id, where it was typed and the message', () => {
  const item = { id: 'f7q', title: 'the rail is too wide in the hub', repo: 'dot-demo', root: '/home/u/p/dot-demo' }
  assert.equal(
    filerMessage(item),
    '/dominus:todo File this todo from the Todo screen as filing f7q. It was typed in the dot-demo repo (/home/u/p/dot-demo). The message: the rail is too wide in the hub',
  )
  assert.match(filerMessage({ ...item, repo: 'none', root: '/home/u' }), /typed in \/home\/u, outside any repo\./)
  assert.doesNotMatch(filerMessage(item, INSTALLED_CLI), /Run dominus-todo as/)
  assert.match(filerMessage(item, '/wt/bin/dominus-todo'), /\. Run dominus-todo as \/wt\/bin\/dominus-todo\. The message:/, 'a worktree’s copy is named')
  const shot = filerMessage({ ...item, title: 'the rail [Image #1] is too wide', images: [{ n: 1, path: '/s/i/a.png' }] })
  assert.match(shot, /\. The prompt has images attached: \[Image #1\] is \/s\/i\/a\.png\. Read each one .* Keep each \[Image #n\] in the title or note, where the message has it\. The message: the rail \[Image #1\] is too wide$/)
})

test('a hand-off gives the agent the todo’s images, and leaves their placeholders out of its name', () => {
  const it = { id: 'k2x', title: 'Fix [Image #1] the rail', cat: 'bug', repo: 'dot', root: '/r/dot', note: 'Like [Image #2].', images: [{ n: 1, path: '/s/a.png' }, { n: 2, path: '/s/b.png' }] } as Item
  const spec = handoffSpec(it, { coder: 'claude' }, () => true)!
  assert.equal(spec.name, 'fix-the-rail-k2x')
  assert.deepEqual(spec.images, it.images)
  assert.match(launch(spec).argv.at(-1)!, /^Fix \[Image #1\] the rail\n\nLike \[Image #2\]\.\n\nThe prompt has images attached: \[Image #1\] is \/s\/a\.png, \[Image #2\] is \/s\/b\.png\. Read each one with the Read tool before you start\.\n\nThis is todo k2x /)
  assert.equal('images' in handoffSpec({ ...it, images: undefined }, { coder: 'claude' }, () => true)!, false)
})

test('the list moves from its old folder once, and never over a newer one', () => {
  const root = mkdtempSync(join(tmpdir(), 'todo-move-'))
  const from = join(root, 'ghostty-layout', 'todos.json')
  const to = join(root, 'agent-hub', 'todos.json')
  mkdirSync(join(root, 'ghostty-layout'))
  writeFileSync(from, '{"v":1,"items":[]}')
  assert.equal(moveOldStore(from, to), true)
  assert.equal(existsSync(from), false)
  assert.equal(readFileSync(to, 'utf8'), '{"v":1,"items":[]}')
  writeFileSync(from, 'old')
  assert.equal(moveOldStore(from, to), false)
  assert.equal(readFileSync(to, 'utf8'), '{"v":1,"items":[]}')
})

test('a stored todo with fields of the wrong type is read with them empty', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'todo-odd-')), 'todos.json')
  writeFileSync(file, JSON.stringify({ v: 1, items: [{ id: 'abc', title: 't', created: 1, done: null, cat: -1, note: [1], type: { toString: 1 }, root: null }] }))
  const [item] = load(file)
  assert.deepEqual([item.cat, item.note, item.type, item.root, item.repo], ['follow-up', '', null, '', 'none'])
})
