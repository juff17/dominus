// dominus-todo's work: the todo list the desktop app's Todo screen shows,
// from the command line. bin/dominus-todo only checks that Node can run TypeScript and
// calls main. stdout is what Claude reads back, so what goes wrong quietly
// goes to the todo log.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { parentPid, readStat } from '../../core/procfs.ts'
import { pluginInstalled, pluginMissing } from '../../core/hub-skills.ts'
import { attachFiles } from '../../core/images.ts'
import { isRecord, readJsonFile, str } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { CLAUDE_DIR, TABS_SOCKET, claudeBin } from '../../core/paths.ts'
import type { RunResult } from '../../core/proc.ts'
import { tmuxSyncOf } from '../../core/tmux.ts'
import { fitEffort, model } from '../../settings/models.ts'
import { load as loadSettings } from '../../settings/settings.ts'
import * as todo from '../../services/todos/store.ts'

const log = logger('todo')

export const USAGE = `dominus-todo add [--cat C] [--type T] [--note N] [--dir D] [--by claude|you] title…
dominus-todo file [--dir D] [--image P]… message…  |  file --retry id
dominus-todo list [--all] [--done] [--json]
dominus-todo repos                 the git repos an item can go in
dominus-todo done|undo|rm id…
dominus-todo edit id [--title T] [--cat C] [--type T] [--note N] [--dir D]
add records the repo, branch and worktree of D (default: here; none for no
repo), and, when run from a tab of the Ghostty layout, that tab's tmux pane
and the Claude session it runs under, so Dominus can go back to it. file
has Claude, with the filing model from Settings, write the title, category,
type and note from a message: the message shows as a filing item until
Claude's add --filing id replaces it, or as failed. list shows this repo's open items; --all every repo's. Categories:
bug, feature, follow-up (the default), docs, question, other (alias misc).
Types, which are optional: research, decide, action, review, chore;
--type none clears one. Outside a git repo the item's repo is none.
edit --dir moves an item to D's repo, or to none. file --image attaches
an image the message calls [Image #n], n counting from 1 in the order given.`

// A failure the user is told about on stderr, with exit code 1.
export class CliError extends Error {}
const fail = (message: string): never => {
  throw new CliError(message)
}

// ------------------------------------------------------------ flags

type FlagKind = 'bool' | 'value' | 'list'
type Flags = Record<string, FlagKind>
type Opts<F extends Flags> = { [K in keyof F]?: F[K] extends 'bool' ? true : F[K] extends 'list' ? string[] : string }

// Flags anywhere among the words; the rest are positional, and so is
// everything after --. A 'list' flag may be given more than once.
export function parse<F extends Flags>(argv: readonly string[], flags: F): { opts: Opts<F>; rest: string[] } {
  const opts: Record<string, true | string | string[]> = {}
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]
    if (word === '--') {
      rest.push(...argv.slice(i + 1))
      break
    }
    const name = word.startsWith('--') ? word.slice(2).split('=')[0] : ''
    const kind = name ? flags[name] : undefined
    if (!name) rest.push(word)
    else if (kind === 'bool') opts[name] = true
    else if (kind === 'value' || kind === 'list') {
      const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : argv[++i]
      if (value === undefined) fail(`--${name} needs a value`)
      const had = opts[name]
      opts[name] = kind === 'list' ? [...(Array.isArray(had) ? had : []), value] : value
    } else fail(`unknown flag --${name}`)
  }
  return { opts: opts as Opts<F>, rest }
}

function pickCategory(input: string | undefined): todo.CategoryName | undefined {
  if (input === undefined) return undefined
  const cat = todo.category(input)
  if (!cat) fail(`unknown category "${input}"; use ${todo.CATEGORIES.map(c => c.name).join(', ')}`)
  return cat
}

// null for none, which clears the type.
function pickType(input: string | undefined): todo.TypeName | null | undefined {
  if (input === undefined) return undefined
  const type = todo.taskType(input)
  if (type === undefined) fail(`unknown type "${input}"; use ${todo.TYPES.map(t => t.name).join(', ')} or none`)
  return type
}

const existing = (dir: string): string => (existsSync(dir) ? resolve(dir) : fail(`--dir ${dir} doesn't exist`))

// ------------------------------------------------------------ where it runs

// tmux's words when nothing listens on the socket, or the sandbox keeps it
// shut.
const UNREACHABLE = /no server running|error connecting to|Operation not permitted|Permission denied/i

// The tab this runs in, when that's a tab of the layout's tab session. Only
// the pane: its window shows in several sessions, so a client looks up the
// window's own when it goes there. The tab server's start time goes with it
// (Item's paneServer), as pane ids start again from %0 on a new server. A
// sandboxed agent can't reach the socket unless Settings allow local
// sockets, which leaves the item without the start time: debug, not news.
type StartTime = (socket: string, pane: string) => RunResult
const startTime: StartTime = (socket, pane) => tmuxSyncOf({ opts: { timeout: 2000 } }).at(socket)('display', '-p', '-t', pane, '#{start_time}')

export function tab(env: NodeJS.ProcessEnv = process.env, ask: StartTime = startTime): { pane?: string; paneServer?: string } {
  const pane = env.TMUX_PANE
  const socket = (env.TMUX ?? '').split(',')[0]
  if (!pane || basename(socket) !== TABS_SOCKET) return {}
  const r = ask(socket, pane)
  const paneServer = r.ok ? r.out.trim() : ''
  if (!r.ok) {
    if (env.DOMINUS_SANDBOX === '1' || UNREACHABLE.test(r.err)) log.debug('tab server unreachable', { pane, err: r.err })
    else log.warn('tab server unreadable', { pane, err: r.err })
  }
  return paneServer ? { pane, paneServer } : { pane }
}

// The Claude session this runs under: the nearest parent process Claude keeps
// a session file for.
export function claudeSession(start = process.ppid, claudeDir = CLAUDE_DIR, parent = (pid: number) => parentPid(readStat(pid))): { session?: string; agent?: string } {
  let pid = start
  for (let depth = 0; pid > 1 && depth < 20; depth++) {
    // Most processes up the tree aren't Claude, so have no file, which
    // readJsonFile doesn't log.
    const s = readJsonFile(join(claudeDir, 'sessions', `${pid}.json`), log, 'claude session unreadable')
    const sessionId = isRecord(s) ? str(s.sessionId) : ''
    if (sessionId) return { session: sessionId, agent: isRecord(s) ? str(s.name) : '' }
    try {
      pid = parent(pid)
    } catch (error) {
      // The process exited meanwhile; the item goes in without a session.
      log.debug('parent process unreadable', { pid, err: errorMessage(error) })
      break
    }
  }
  return {}
}

// ------------------------------------------------------------ the filer

// Whether item is still filing under this process, not filed, dropped or
// handed to a later filer by a retry.
const ownFiling = (item: todo.Item): boolean => item.filing?.pid === process.pid

// Runs Claude on a filing item and waits. Resolves to '' once the item is
// filed or was dropped meanwhile, or to what went wrong. `cli` is this same
// program as it was started (the installed link, or a worktree's copy), so
// the filer's add matches it.
function runFiler(item: todo.Item, cli: string): Promise<string> {
  if (!pluginInstalled()) {
    log.error('filer not started', { id: item.id, err: 'plugin missing' })
    return Promise.resolve(pluginMissing())
  }
  const settings = loadSettings()
  const filer = {
    model: model(settings['todo.filing.model'])?.api ?? settings['todo.filing.model'],
    effort: fitEffort(settings['todo.filing.model'], settings['todo.filing.effort']),
    limitMs: settings['todo.filing.limit'] * 60 * 1000,
  }
  const repos = todo.knownRepos(todo.load())
  const roots = [...new Set(repos.map(r => dirname(r.root)))]
  const dir = [item.worktree, item.cwd, item.root].find(d => d && existsSync(d)) || homedir()
  // The message goes first: --allowedTools and --disallowedTools take every
  // word after them, up to the next flag.
  const clis = [...new Set([cli, todo.INSTALLED_CLI, '~/.local/share/dominus/backend/bin/dominus-todo'])]
  const args = [
    '-p',
    todo.filerMessage(item, cli),
    '--model',
    filer.model,
    '--effort',
    filer.effort,
    '--permission-mode',
    'dontAsk',
    // dontAsk denies every tool but these: the read-only search and the CLI's
    // add and repos.
    '--allowedTools',
    ...clis.flatMap(c => [`Bash(${c} add *)`, `Bash(${c} repos*)`]),
    'Bash(ls *)',
    'Grep',
    'Glob',
    'Read',
    // The todo skill comes in through the message; no other skill does.
    '--disallowedTools',
    'Skill',
    ...roots.flatMap(r => ['--add-dir', r]),
    // So Read can look at the images the message names.
    ...(todo.imagesOf(item).length ? ['--add-dir', todo.IMAGES_DIR] : []),
  ]
  return new Promise(done => {
    let output = ''
    let late = false
    const child = spawn(claudeBin(), args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => {
      late = true
      child.kill()
    }, filer.limitMs)
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4000)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    // Dropping a filing item in the Todo screen stops this process.
    process.on('SIGTERM', () => {
      child.kill()
      process.exit(1)
    })
    child.on('error', error => {
      clearTimeout(timer)
      done(`couldn't start claude: ${error.message}`)
    })
    child.on('close', code => {
      clearTimeout(timer)
      // Still this filer's: a retry (r) hands the item to a new filer, whose
      // pid replaces this one's, and what this one says is no longer news.
      const still = todo.load().find(i => i.id === item.id && ownFiling(i))
      if (!still) return done('')
      const said = output.trim().split('\n').filter(Boolean).pop()?.slice(0, 200) ?? ''
      if (late) return done(`Claude took longer than ${filer.limitMs / 60000} minutes`)
      if (code) return done(`claude exited with code ${code}${said ? `: ${said}` : ''}`)
      done(`Claude finished without filing it${said ? `: ${said}` : ''}`)
    })
  })
}

// ------------------------------------------------------------ the commands

export function show(item: todo.Item, now = Date.now()): string {
  const cat = todo.CATEGORIES.find(c => c.name === item.cat)?.short ?? item.cat
  const mark = item.done ? '[x]' : '[ ]'
  const where = `${item.type ? `${item.type} · ` : ''}${item.repo}${item.branch ? `@${item.branch}` : ''} · ${todo.age(now - item.created)}`
  const lines = [`${item.id}  ${mark} ${cat.padEnd(6)}  ${item.title}  (${where})`]
  if (item.note) lines.push(...item.note.split('\n').map(l => `        ${l}`))
  for (const image of todo.imagesOf(item)) lines.push(`        [Image #${image.n}] ${image.path}`)
  return lines.join('\n')
}

const described = (item: todo.Item): string => `${item.id}: ${item.title} (${[item.cat, item.type, item.repo].filter(Boolean).join(', ')})`

// The filer's add: fills in the filing item, which already has the
// repo it was sent from; --dir moves it to the repo the message is about, or
// to none when it's about no repo. No tab or session: the filer's is gone
// once it's done.
async function fillFiled(id: string, title: string, opts: Opts<typeof ADD_FLAGS>, type: todo.TypeName | null | undefined): Promise<string> {
  let moved: todo.Fields = {}
  if (opts.dir === 'none') {
    // Outside git the folder stays the item's root, as add does; a repo's
    // root would list it as that repo's, so home stands in.
    const sent = todo.load().find(i => i.id === id && i.filing)
    moved = { repo: 'none', worktree: '', branch: '', ...(sent?.repo !== 'none' && { root: homedir() }) }
  } else if (opts.dir) {
    const dir = existing(opts.dir)
    moved = { cwd: dir, ...(await todo.repoOf(dir)) }
    if (moved.repo === 'none') fail(`--dir ${opts.dir} isn't in a git repo; use --dir none for no repo`)
  }
  const item = todo.fill(id, {
    title,
    cat: pickCategory(opts.cat) ?? todo.DEFAULT_CATEGORY,
    ...(type ? { type } : {}),
    note: opts.note ?? '',
    by: 'claude',
    ...moved,
  })
  if (!item) return fail(`nothing is filing as ${id}: it was dropped or filed already`)
  return `Filed ${described(item)}`
}

const ADD_FLAGS = { cat: 'value', type: 'value', note: 'value', dir: 'value', by: 'value', filing: 'value' } as const

async function add(args: string[]): Promise<string> {
  const { opts, rest } = parse(args, ADD_FLAGS)
  const title = rest.join(' ').trim()
  if (!title) fail('add needs a title')
  const type = pickType(opts.type)
  if (opts.filing) return fillFiled(opts.filing, title, opts, type)
  const dir = existing(opts.dir === 'none' ? homedir() : opts.dir || process.cwd())
  const claude = claudeSession()
  const by = opts.by ?? (claude.session ? 'claude' : 'you')
  if (by !== 'claude' && by !== 'you') return fail('--by is claude or you')
  const item = todo.add({
    title,
    cat: pickCategory(opts.cat) ?? todo.DEFAULT_CATEGORY,
    ...(type ? { type } : {}),
    note: opts.note ?? '',
    by,
    cwd: dir,
    // About no repo, even when home is one (a dotfiles repo): none, as
    // fillFiled and edit put it.
    ...(opts.dir === 'none' ? { root: dir, repo: 'none', worktree: '', branch: '' } : await todo.repoOf(dir)),
    ...tab(),
    ...claude,
  })
  if (!item) return fail("the todo list couldn't be written; see the todo log")
  return `Added ${described(item)}`
}

async function file(args: string[], cli: string): Promise<string> {
  const { opts, rest } = parse(args, { dir: 'value', retry: 'value', image: 'list' })
  const filing = { started: Date.now(), pid: process.pid }
  let item: todo.Item | undefined
  if (opts.retry) {
    // Not from a filer still at work: two would both file it, and the first
    // to finish would take the other's record.
    item = todo.change(opts.retry, it => (it.filing && !todo.filerAlive(it.filing.pid) ? { filing } : {}))
    if (!item?.filing) return fail(`no filing todo matches "${opts.retry}"`)
    if (item.filing.pid !== process.pid) fail(`${item.id} is still being filed by process ${item.filing.pid}; wait for it to finish or fail`)
  } else {
    const message = rest.join(' ').trim()
    if (!message) fail('file needs a message')
    const dir = existing(opts.dir || process.cwd())
    const missing = (opts.image ?? []).find(p => !existsSync(p))
    if (missing) fail(`--image ${missing} doesn't exist`)
    const images = attachFiles((opts.image ?? []).map(p => resolve(p)), todo.IMAGES_DIR).map((c, i) => ({ n: i + 1, path: 'image' in c ? c.image : fail(c.error) }))
    item = todo.add({ title: message, by: 'claude', cwd: dir, ...(await todo.repoOf(dir)), filing, ...(images.length ? { images } : {}) })
    if (!item) return fail("the todo list couldn't be written; see the todo log")
  }
  process.stdout.write(`Filing ${item.id} with Claude: ${item.title}\n`)
  const error = await runFiler(item, cli)
  if (error) {
    // Only onto this filer's own record, and without its pid: this process
    // is about to exit, and dropping the item later signals whatever pid
    // the record holds.
    todo.change(item.id, it => (ownFiling(it) && it.filing ? { filing: { started: it.filing.started, error } } : {}))
    fail(error)
  }
  const filed = todo.load().find(i => i.id === item.id)
  if (!filed) return `Dropped ${item.id}`
  if (filed.filing) return `Retried ${item.id}: a later filer has it`
  return `Filed ${filed.id}: ${filed.title} (${filed.cat}, ${filed.repo})`
}

function repos(): string {
  const known = todo.knownRepos(todo.load())
  return known.length ? known.map(r => `${r.repo}\t${r.root}`).join('\n') : 'No git repos known yet: none are on the list.'
}

async function list(args: string[]): Promise<string> {
  const { opts } = parse(args, { all: 'bool', done: 'bool', json: 'bool' })
  const { root } = await todo.repoOf(process.cwd())
  const rank = (cat: string) => todo.CATEGORIES.findIndex(c => c.name === cat)
  const items = todo
    .load()
    .filter(i => !i.filing && (opts.all || i.root === root) && (opts.done || !i.done))
    .sort((a, b) => rank(a.cat) - rank(b.cat) || a.created - b.created)
  if (opts.json) return JSON.stringify(items, null, 1)
  if (!items.length) return opts.all ? 'No open todos.' : `No open todos in ${basename(root)}.`
  return items.map(i => show(i)).join('\n')
}

const MARKED = { done: 'Done', undo: 'Reopened', rm: 'Removed' } as const

// A filer runs in a process group of its own: its Claude goes with it.
function stopFiler(pid: number): void {
  try {
    process.kill(-pid)
  } catch {
    try {
      process.kill(pid)
    } catch (err) {
      log.warn('filer not stopped', { pid, err: errorMessage(err) })
    }
  }
}

function mark(command: keyof typeof MARKED, ids: string[]): string {
  if (!ids.length) fail(`${command} needs an id`)
  const said: string[] = []
  for (const id of ids) {
    const item = command === 'rm' ? todo.remove(id) : todo.change(id, { done: command === 'done' ? Date.now() : null })
    if (command === 'rm' && item?.filing?.pid && todo.filerAlive(item.filing.pid)) stopFiler(item.filing.pid)
    if (!item) {
      // The ones before it are done: say so before failing on this one.
      if (said.length) process.stdout.write(`${said.join('\n')}\n`)
      fail(`no single todo matches "${id}"`)
    } else said.push(`${MARKED[command]} ${item.id}: ${item.title}`)
  }
  return said.join('\n')
}

async function edit(args: string[]): Promise<string> {
  const { opts, rest } = parse(args, { title: 'value', cat: 'value', type: 'value', note: 'value', dir: 'value' })
  if (rest.length !== 1) fail('edit needs one id')
  const fields: todo.Fields = {}
  if (opts.title !== undefined) fields.title = opts.title.trim() || fail('a todo needs a title')
  if (opts.cat !== undefined) fields.cat = pickCategory(opts.cat)
  if (opts.type !== undefined) fields.type = pickType(opts.type)
  if (opts.note !== undefined) fields.note = opts.note
  // Moves the item as the API's edit does: to the repo's main
  // checkout with no branch or worktree, and without the Claude session,
  // which can only resume where it ran. No repo goes under home.
  if (opts.dir === 'none') {
    Object.assign(fields, { repo: 'none', root: homedir(), cwd: homedir(), worktree: '', branch: '', session: '' })
  } else if (opts.dir !== undefined) {
    const { repo, root } = await todo.repoOf(existing(opts.dir))
    if (repo === 'none') fail(`--dir ${opts.dir} isn't in a git repo; use --dir none for no repo`)
    Object.assign(fields, { repo, root, cwd: root, worktree: '', branch: '', session: '' })
  }
  if (!Object.keys(fields).length) fail('edit needs --title, --cat, --type, --note or --dir')
  const item = todo.change(rest[0], fields)
  if (!item) return fail(`no single todo matches "${rest[0]}"`)
  return `Edited ${described(item)}`
}

// What the command prints, or a CliError. `cli` is the program's own path,
// which the filer runs again.
async function run(command: string | undefined, args: string[], cli: string): Promise<string> {
  switch (command) {
    case 'add':
      return add(args)
    case 'file':
      return file(args, cli)
    case 'repos':
      return repos()
    case 'list':
      return list(args)
    case 'done':
    case 'undo':
    case 'rm':
      return mark(command, args)
    case 'edit':
      return edit(args)
    case undefined:
    case 'help':
    case '--help':
      return USAGE
    default:
      return fail(`unknown command ${command}\n${USAGE}`)
  }
}

// The exit code.
export async function main(argv: string[], cli = process.argv[1]): Promise<number> {
  todo.moveOldStoreOnce()
  const [command, ...args] = argv
  try {
    process.stdout.write(`${await run(command, args, cli)}\n`)
    return 0
  } catch (err) {
    if (!(err instanceof CliError)) throw err
    process.stderr.write(`dominus-todo: ${err.message}\n`)
    return 1
  }
}
