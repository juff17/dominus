import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { skillCommand } from '../../core/hub-skills.ts'
import { todoFiler } from '../../core/prompts/todo-filer.ts'
import { handoffNote, handoffRules } from '../../core/prompts/todo-handoff.ts'
import { type Image, Kind, imageList, imagesDir, imagesLine, withoutImages } from '../../core/images.ts'
import { dir, file } from '../../core/contract.ts'
import { isRecord, readJson, str, writeAtomic } from '../../core/json.ts'
import { LockHeld, lockSync } from '../../core/lock.ts'
import { errCode, errorMessage, logger, warnOnce } from '../../core/log.ts'
import { t, text } from '../../core/text.ts'
import { type TaskSpec, slug } from '../../agents/launch.ts'
import { readCmdline } from '../../core/procfs.ts'
import { load as settings } from '../../settings/settings.ts'
import type { Settings } from '../../settings/catalog.ts'
import { expandHome } from '../../core/paths.ts'
import { PromptId } from '../../settings/prompts.ts'
import { Merge } from '../../core/prompts/merge.ts'

const log = logger('todo')

export const STORE = file('todos')
export const OLD_STORE = join(dirname(dir('state')), 'ghostty-layout/todos.json')

export const CATEGORIES = [
  { name: 'bug', short: 'bug' },
  { name: 'feature', short: 'feat' },
  { name: 'follow-up', short: 'follow' },
  { name: 'docs', short: 'docs' },
  { name: 'question', short: 'ask' },
  { name: 'other', short: 'other' },
] as const
export type CategoryName = (typeof CATEGORIES)[number]['name']
export const DEFAULT_CATEGORY: CategoryName = 'follow-up'
const ALIASES: Record<string, CategoryName> = {
  fix: 'bug',
  feat: 'feature',
  follow: 'follow-up',
  followup: 'follow-up',
  doc: 'docs',
  ask: 'question',
  q: 'question',
  misc: 'other',
}

export const TYPES = [
  { name: 'research' },
  { name: 'decide' },
  { name: 'action' },
  { name: 'review' },
  { name: 'chore' },
] as const
export type TypeName = (typeof TYPES)[number]['name']
const TYPE_ALIASES: Record<string, TypeName> = { do: 'action', act: 'action', task: 'action' }

export type Filing = { started: number; pid?: number; error?: string; state?: 'filing' | 'failed' }
export const HandoffWhere = { Tab: 'tab', Bg: 'bg' } as const
export type HandoffWhere = (typeof HandoffWhere)[keyof typeof HandoffWhere]
export type Handoff = { name: string; where: HandoffWhere; pane: string; at: number; server?: string; jobId?: string }

export const ItemBy = { Claude: 'claude', You: 'you' } as const
export type ItemBy = (typeof ItemBy)[keyof typeof ItemBy]
export type Item = {
  id: string
  title: string
  cat: string
  type?: string | null
  note: string
  by?: ItemBy
  created: number
  done: number | null
  root: string
  repo: string
  cwd?: string
  worktree?: string
  branch?: string
  pane?: string
  paneServer?: string
  session?: string
  agent?: string
  handoff?: Handoff
  filing?: Filing
  images?: Image[]
}

export const IMAGES_DIR = imagesDir(Kind.Todo)
export const IMAGES_KEPT_MS = 24 * 60 * 60 * 1000
export const imagesOf = (item: Pick<Item, 'images'>): Image[] => imageList(item.images)

export type RepoPlace = { root: string; repo: string; worktree: string; branch: string }
export type Here = RepoPlace & { folder: string }
export type KnownRepo = { repo: string; root: string }

export const KEEP_DONE_MS = 7 * 24 * 60 * 60 * 1000
export const keepDoneMs = (v: Pick<Settings, 'todo.keepDone'>): number => v['todo.keepDone'] * 24 * 60 * 60 * 1000

export const FILING_TIMEOUT_MS = 5 * 60 * 1000
export const filingTimeoutMs = (v: Pick<Settings, 'todo.filing.limit'>): number => Math.max(FILING_TIMEOUT_MS, (v['todo.filing.limit'] + 2) * 60 * 1000)

export const FilingState = { Filing: 'filing', Failed: 'failed', None: '' } as const
export type FilingState = (typeof FilingState)[keyof typeof FilingState]

export function filerAlive(pid: number | undefined, read = (pid: number): string => readCmdline(pid)): boolean {
  if (!pid || pid < 1) return false
  let argv: string[]
  try {
    argv = read(pid).split(' ')
  } catch (error) {
    if (errCode(error) !== 'ENOENT' && errCode(error) !== 'ESRCH') log.debug('filer unreadable', { pid, err: errorMessage(error) })
    return false
  }
  return argv.some(arg => ['dominus-todo', 'ghostty-todo'].includes(basename(arg))) && argv.includes('file')
}

export function filingState(item: Pick<Item, 'filing'>, now = Date.now(), timeout = FILING_TIMEOUT_MS, alive = filerAlive): FilingState {
  if (!item.filing) return FilingState.None
  const { error, started, pid, state } = item.filing
  if (state) return state
  if (error) return FilingState.Failed
  if (pid) return alive(pid) ? FilingState.Filing : FilingState.Failed
  return now - started > timeout ? FilingState.Failed : FilingState.Filing
}

function pick<N extends string>(word: string, aliases: Record<string, N>, names: readonly { name: N }[]): N | undefined {
  if (Object.hasOwn(aliases, word)) return aliases[word]
  const matches = names.filter(c => c.name.startsWith(word))
  return matches.length === 1 ? matches[0].name : undefined
}

const wordOf = (input: unknown): string =>
  String(input ?? '')
    .trim()
    .toLowerCase()

export function category(input: unknown): CategoryName | undefined {
  const word = wordOf(input)
  return word ? pick(word, ALIASES, CATEGORIES) : undefined
}

export function taskType(input: unknown): TypeName | null | undefined {
  const word = wordOf(input)
  if (!word) return undefined
  if (word === 'none') return null
  return pick(word, TYPE_ALIASES, TYPES)
}

type CategoryWords = Record<string, { name: string; short: string } | undefined>
export const categoryName = (cat: string): string => text<CategoryWords>('todo.categories')[cat]?.name ?? cat
export const categoryShort = (cat: string): string => text<CategoryWords>('todo.categories')[cat]?.short ?? cat

const ID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz'

export function newId(items: readonly Pick<Item, 'id'>[], random = Math.random): string {
  const taken = new Set(items.map(i => i.id))
  for (let length = 3; ; length++) {
    for (let tries = 0; tries < 20; tries++) {
      const id = Array.from({ length }, () => ID_CHARS[Math.floor(random() * 36)]).join('')
      if (!taken.has(id)) return id
    }
  }
}

export const prune = <I extends Pick<Item, 'done'>>(items: readonly I[], now = Date.now(), keep = KEEP_DONE_MS): I[] =>
  items.filter(i => !i.done || now - i.done < keep)

export function find<I extends Pick<Item, 'id'>>(items: readonly I[], id: string): I | undefined {
  const exact = items.find(i => i.id === id)
  if (exact) return exact
  const matches = items.filter(i => i.id.startsWith(id))
  return matches.length === 1 ? matches[0] : undefined
}

export function age(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60000))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / (24 * 60))}d`
}



const isItem = (v: unknown): v is Item =>
  isRecord(v) && typeof v.id === 'string' && typeof v.title === 'string' && typeof v.created === 'number'

const whole = (i: Item): Item => ({ ...i, ...(i.type === undefined ? {} : { type: str(i.type) || null }), cat: str(i.cat) || DEFAULT_CATEGORY, note: str(i.note), root: str(i.root), repo: str(i.repo) || 'none' })

function read(file: string): { items: Item[]; other: unknown[] } {
  const r = readJson(file)
  if (!r.found && r.missing) return { items: [], other: [] }
  if (!r.found) throw new Error(t('todo.store.unreadable', { file, err: errorMessage(r.err) }))
  const data = r.value
  if (!isRecord(data) || !Array.isArray(data.items) || (typeof data.v === 'number' && data.v > 1)) {
    throw new Error(t('todo.store.unreadable', { file, err: 'not a todo list this version can read' }))
  }
  const entries: unknown[] = data.items
  const items = entries.filter(isItem).map(whole)
  const other = entries.filter(e => !isItem(e))
  if (other.length) warnOnce(log, 'store entries skipped', new Error('not todo entries'), { path: file, n: other.length })
  return { items, other }
}

export const load = (file = STORE): Item[] => read(file).items

export function stamp(file = STORE): string {
  try {
    const { mtimeMs, size } = statSync(file)
    return `${mtimeMs}:${size}`
  } catch (error) {
    if (errCode(error) !== 'ENOENT') log.warn('store not statted', { path: file, err: errorMessage(error) })
    return ''
  }
}

export const STALE_LOCK_MS = 2000

function withStoreLock<T>(lock: string, fn: () => T): T {
  let release: () => void
  try {
    release = lockSync(lock, { staleMs: STALE_LOCK_MS, log })
  } catch (error) {
    if (error instanceof LockHeld) throw new Error(t('todo.store.locked', { lock }))
    throw error
  }
  try {
    return fn()
  } finally {
    release()
  }
}

export function moveOldStore(from = OLD_STORE, to = STORE): boolean {
  if (from === to) return false
  if (existsSync(to) || !existsSync(from)) return false
  return withStoreLock(`${from}.lock`, () => {
    if (existsSync(to) || !existsSync(from)) return false
    mkdirSync(dirname(to), { recursive: true })
    renameSync(from, to)
    log.info('store moved', { from, to })
    return true
  })
}

export function moveOldStoreOnce(): void {
  if (process.env.TODO_FILE) return
  try {
    moveOldStore()
  } catch (error) {
    log.warn('store not moved', { from: OLD_STORE, to: STORE, err: errorMessage(error) })
  }
}

export type Change<T> = { items: Item[]; value?: T }

export function update<T>(change: (items: Item[]) => Change<T>, file = STORE): T | undefined {
  return withStoreLock(`${file}.lock`, () => {
    const { items: before, other } = read(file)
    const { items, value } = change(before)
    writeAtomic(file, `${JSON.stringify({ v: 1, items: [...prune(items, Date.now(), keepDoneMs(settings())), ...other] }, null, 1)}\n`)
    return value
  })
}

export type NewItem = Partial<Item> & Pick<Item, 'title' | 'root' | 'repo'>

export function add(fields: NewItem, file = STORE): Item | undefined {
  return update(items => {
    const item: Item = { id: newId(items), created: Date.now(), done: null, cat: DEFAULT_CATEGORY, note: '', ...fields }
    return { items: [...items, item], value: item }
  }, file)
}

export type Fields = Partial<Item>

export function change(id: string, fields: Fields | ((item: Item) => Fields), file = STORE): Item | undefined {
  return update<Item>(items => {
    const item = find(items, id)
    if (!item) return { items }
    const changed = { ...item, ...(typeof fields === 'function' ? fields(item) : fields) }
    return { items: items.map(i => (i === item ? changed : i)), value: changed }
  }, file)
}

export function fill(id: string, fields: Fields, file = STORE): Item | undefined {
  return update<Item>(items => {
    const item = items.find(i => i.id === id && i.filing)
    if (!item) return { items }
    const { filing, ...rest } = item
    const filled = { ...rest, ...fields }
    return { items: items.map(i => (i === item ? filled : i)), value: filled }
  }, file)
}

export function remove(id: string, file = STORE): Item | undefined {
  return update(items => {
    const item = find(items, id)
    return { items: items.filter(i => i !== item), value: item }
  }, file)
}

export function removeIf(id: string, which: (item: Item) => boolean = () => true, file = STORE): Item | undefined {
  return update(items => {
    const item = items.find(i => i.id === id && which(i))
    return { items: items.filter(i => i !== item), value: item }
  }, file)
}

export function replaceFiling(id: string, fields: Fields, file = STORE): Item | undefined {
  return update<Item>(items => {
    const item = items.find(i => i.id === id)
    if (!item) return { items }
    const { filing, ...rest } = item
    const replaced = { ...rest, ...fields }
    return { items: items.map(i => (i === item ? replaced : i)), value: replaced }
  }, file)
}

const GIT_TIMEOUT_MS = 10000

const git = (args: string[], cwd: string): Promise<string> =>
  new Promise<string>(done => void execFile('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS }, (error, out) => done(error ? '' : out.trim()))).catch((err: unknown) => {
    log.warn('git not started', { cwd: cwd.slice(0, 200), err: errorMessage(err) })
    return ''
  })

export async function repoOf(dir: string): Promise<RepoPlace> {
  const top = await git(['rev-parse', '--show-toplevel'], dir)
  if (!top) return { root: resolve(dir), repo: 'none', worktree: '', branch: '' }
  const common = resolve(top, await git(['rev-parse', '--git-common-dir'], top))
  const root = basename(common) === '.git' ? dirname(common) : top
  const branch = (await git(['branch', '--show-current'], top)) || (await git(['rev-parse', '--short', 'HEAD'], top))
  return { root, repo: basename(root), worktree: top === root ? '' : top, branch }
}

export type KnownReposOptions = { exists?: (path: string) => boolean; list?: (dir: string) => string[] }

export type Exists = (path: string) => boolean

export function knownRepos(
  items: readonly Pick<Item, 'repo' | 'root'>[],
  { exists = existsSync, list = dir => readdirSync(dir) }: KnownReposOptions = {},
): KnownRepo[] {
  const roots = new Set(items.filter(i => i.repo !== 'none' && i.root).map(i => i.root))
  for (const parent of new Set([...roots].map(r => dirname(r)))) {
    let names: string[] = []
    try {
      names = list(parent)
    } catch (error) {
      log.warn('repo folder unreadable', { path: parent, err: errorMessage(error) })
    }
    for (const name of names) roots.add(join(parent, name))
  }
  return [...roots]
    .filter(root => exists(join(root, '.git')))
    .sort()
    .map(root => ({ repo: basename(root), root }))
}

export const inGit = (item: Pick<Item, 'repo' | 'root'>, exists: Exists = existsSync): boolean =>
  item.repo !== 'none' && !!item.root && exists(join(item.root, '.git'))

export function handoffPlace<I extends Item>(item: I, here: Here | undefined, exists: Exists = existsSync): I {
  if (inGit(item, exists) || !here?.folder) return item
  return { ...item, root: here.root, worktree: here.worktree, cwd: here.folder, repo: here.repo, branch: '' }
}

export async function handoffHere(
  here: Here,
  defaultFolder: string,
  isDir = (d: string): boolean => !!statSync(d, { throwIfNoEntry: false })?.isDirectory(),
): Promise<Here> {
  const folder = defaultFolder && expandHome(defaultFolder)
  if (!folder || !isDir(folder)) return here
  return { folder, ...(await repoOf(folder)) }
}

export type HandoffSpec = TaskSpec & { name: string; prompt: string }

export type HandoffOptions = { worktree?: boolean; model?: string; mode?: string; effort?: string; merge?: Settings['todo.handoff.merge'] }

const handoffTask = (item: Item): string => [item.title.trim(), item.note?.trim()].filter(Boolean).join('\n\n')

const handoffAbout = (item: Item): string => [`a ${item.cat} in ${item.repo}`, item.branch && `added on ${item.branch}`].filter(Boolean).join(', ')

export function handoffSpec(
  item: Item,
  { worktree = true, model = 'opus', mode = 'auto', effort = 'medium', merge = Merge.Pr }: HandoffOptions = {},
  exists: Exists = existsSync,
): HandoffSpec | undefined {
  const own = worktree && inGit(item, exists)
  const places = own ? [item.root, item.worktree, item.cwd] : [item.worktree, item.cwd, item.root]
  const cwd = places.find(d => d && exists(d))
  if (!cwd) return undefined
  const id = slug(item.id)
  const words = slug(withoutImages(item.title)).split('-').slice(0, 4).join('-').slice(0, 40 - id.length - 1).replace(/-+$/, '')
  const name = words ? `${words}-${id}` : id
  const images = imagesOf(item)
  return {
    kind: 'task',
    agent: PromptId.TodoHandoff,
    cwd,
    name,
    prompt: handoffTask(item),
    hub: handoffRules(item.id, own, merge),
    note: handoffNote(item.id, handoffAbout(item)),
    worktree: own,
    model,
    mode,
    effort,
    ...(images.length ? { images } : {}),
  }
}

export const INSTALLED_CLI = join(homedir(), '.local/share/dominus/backend/bin/dominus-todo')
export function filerMessage(item: Pick<Item, 'id' | 'title' | 'repo' | 'root' | 'images'>, cli = INSTALLED_CLI): string {
  const where = item.repo === 'none' ? `${item.root}, outside any repo` : `the ${item.repo} repo (${item.root})`
  return todoFiler({
    command: skillCommand('todo'),
    id: item.id,
    where,
    cli: cli === INSTALLED_CLI ? undefined : cli,
    pictures: imagesLine(imagesOf(item)),
    message: item.title,
  })
}
