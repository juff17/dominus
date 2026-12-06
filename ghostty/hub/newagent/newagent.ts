#!/usr/bin/env node
// The hub's New agent form, for a task: run as an overlay (tui/overlay.ts) over the whole
// window so it has room whether the hub shows the board or the narrow list
// beside an open session. Monitors start from Alt+M (viewer/monitors), not
// here. It only asks: what you chose goes to the result file as JSON and
// the hub starts the agent once the popup closes; Esc leaves no file.
//   newagent.ts <result file> <{"folder": "...", "recents": [...]}>

import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { TaskSpec } from '../../agents/launch.ts'
import { logCrashes } from '../../core/crash.ts'
import { writeAtomic } from '../../core/json.ts'
import { oneLine } from '../../core/plain.ts'
import { type Image, type Pasted, attachFiles, imageFiles, imagesDir, keptImages, nextNumber, pasteImage, placeholder, sweepImages } from '../../core/images.ts'
import { expandHome as expand, tilde } from '../../core/paths.ts'
import { type Menu, complete, matchesOf, suggestion as pathSuggestion } from '../../tui/complete.ts'
import { CTRL_C, CTRL_E, CTRL_S, CTRL_V, leftPress } from '../../tui/input.ts'
import { type LineState, editLine, insertAt, length, rowOf, rowStep, wrapRows } from '../../tui/line.ts'
import { button, chips, field, fieldLabel, radio, select } from '../../tui/controls.ts'
import { t } from '../../core/text.ts'
import { EFFORT, MODE, MODEL, OFF_ON, row } from '../../settings/catalog.ts'
import { fitEffort, modelEfforts } from '../../settings/models.ts'
import { defaultFolder, load as settings } from '../../settings/settings.ts'
import { type Overlay, openOverlay, overlayBox } from '../../tui/overlay.ts'
import { BOLD, P, type Span, bg, clean, fg, render, tokens, width } from '../../tui/term.ts'
import { logger } from '../../core/log.ts'
import { clampScroll, keepInView } from '../../tui/list.ts'
import { wheelOf, wheelStep } from '../../tui/wheel.ts'

const HOME = homedir()
const log = logger('newagent')

// Each option's label and note are newAgent.branch.<id> in core/text.json.
type Option<I extends string> = { id: I; label: string; sub: string }
const options = <I extends string>(group: string, list: { id: I }[]): Option<I>[] =>
  list.map(o => ({ ...o, label: t(`newAgent.${group}.${o.id}.label`), sub: t(`newAgent.${group}.${o.id}.sub`) }))
const BRANCH = options<'current' | 'worktree'>('branch', [{ id: 'current' }, { id: 'worktree' }])
// Default is for an agent that isn't about one repo: it runs in Settings ›
// General › Default folder, with no folder to pick, and on its current
// branch unless you choose a worktree.
const WHERE = options<'folder' | 'default'>('where', [{ id: 'folder' }, { id: 'default' }])
// What a task starts with comes from Settings (newAgent.task.*); 'default'
// is still a choice, for Claude's own.
const STARTS_WITH = ['model', 'mode', 'effort', 'chrome'] as const
type StartsWith = (typeof STARTS_WITH)[number]
const CHOICES: Record<StartsWith, readonly string[]> = { model: MODEL, mode: MODE, effort: EFFORT, chrome: OFF_ON }
const BOX = bg(P.base)
// Space between the overlay's frame and the form.
const MARGIN_X = 3
const MARGIN_Y = 1
const HINTS = [
  ['↑/↓', t('newAgent.keys.field')],
  ['←/→', t('newAgent.keys.choose')],
  ['tab', t('newAgent.keys.completeFolder')],
  ['ctrl+s', t('hints.start')],
  ['esc', t('hints.cancel')],
]
  .map(([k, what]) => `${k} ${what}`)
  .join('   ')
// The form: the prompt and its note, a gap, where, folder, recent, a gap,
// branch and its note, a gap, model, mode, effort, chrome, a gap, Start.
// Below it a gap, then the keys. The prompt counts one row here; it wraps
// to as many as PROMPT_ROWS, the frame growing with it, and past that it
// scrolls to keep the caret's row in view.
const BODY_ROWS = 16
const LABEL_COLS = 10
const PROMPT_ROWS = 5

// The overlay frame's size, edges included, with a one-row prompt: just room
// for the form, with the folder and prompt as wide as the keys line. A
// window smaller than that gets all of it.
export const POPUP = {
  w: width(HINTS) + 2 * MARGIN_X + 2,
  h: BODY_ROWS + 2 + 2 * MARGIN_Y + 2,
}

const ESC = '\x1b'
const ENTER = '\r'
const TAB = '\t'
const SHIFT_TAB = '\x1b[Z'
const UP = '\x1b[A'
const DOWN = '\x1b[B'
const RIGHT = '\x1b[C'
const LEFT = '\x1b[D'
const END = '\x1b[F'

type TextField = 'prompt' | 'folder'
// A choice is an index into its options; Recent is -1 while Folder isn't
// one of them.
type ChoiceField = 'where' | 'branch' | 'recent' | StartsWith
export type Field = TextField | ChoiceField | 'start'

// `images` are those pasted into the prompt, each shown there as its
// [Image #n].
export type Form = Record<ChoiceField, number> &
  Record<TextField, LineState> & {
    field: Field
    error: string | null
    images: Image[]
  }
// null for cancel.
export type Done = { done: TaskSpec | null }

// The overlay, once main() has opened it; the hub only imports POPUP.
let ov: Overlay | null = null
const cols = () => ov?.size().cols ?? (process.stdout.columns || 80)
const rows = () => ov?.size().rows ?? (process.stdout.rows || 24)

let RESULT = ''
let recents: string[] = []
let entry: Form
// The last frame's clickable rows, counted from 1.
let hits: { y: number; f: Field }[] = []
// While Tab cycles through the folders that match: where they are, their
// names and which one is in the field.
let menu: Menu | null = null
// The first body row drawn, when the popup is too short for them all.
let top = 0
// The prompt's first row drawn, once it wraps past PROMPT_ROWS.
let promptTop = 0
// Branch under the Runs in choice not shown, swapped in when you switch, so
// Default starts on Current branch and each keeps what you chose in it.
let otherBranch = 0

const isText = (f: Field): f is TextField => f === 'folder' || f === 'prompt'

// The prompt's width in a frame `inner` cells wide, and the rows it wraps to.
const promptWidth = (inner = cols()) => inner - 2 * MARGIN_X - LABEL_COLS
const promptRows = (w = promptWidth()) => wrapRows(entry.prompt.text, w)

// The frame as tall as the prompt's rows need, up to PROMPT_ROWS. Read from
// the window, not the overlay, whose size comes from this.
export function popupBox(screen = { cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }) {
  const inner = overlayBox(screen, POPUP).w - 2
  return { w: POPUP.w, h: POPUP.h + Math.min(PROMPT_ROWS, promptRows(promptWidth(inner)).length) - 1 }
}

// Up and Down move the caret a row while the prompt has one that way.
function promptRow(dir: number): boolean {
  const at = rowStep(entry.prompt.text, entry.prompt.at, promptWidth(), dir)
  if (at === null) return false
  entry.prompt.at = at
  return true
}

const inDefault = () => WHERE[entry.where].id === 'default'

export const fields = (): Field[] => ['prompt', 'where', ...(inDefault() ? [] : (['folder', 'recent'] as const)), 'branch', ...STARTS_WITH, 'start']

// ------------------------------------------------------------ folders

export { matchesOf }

// The cursor is in code points, as tui/line.ts keeps it.
const setFolder = (text: string) => (entry.folder = { text, at: length(text) })

// The folder Folder names, absolute: empty is home, and a relative path is
// from the popup's folder, the one completion listed and isFolder checks.
// The hub saves it to the recents and tmux and the spawn each read it from
// their own folder, so it never leaves the form relative. resolve() also
// drops trailing slashes but keeps / itself.
function folderPath(): string {
  const typed = expand(entry.folder.text.trim())
  return typed ? resolve(typed) : HOME
}

// Recent marks Folder's entry, or none once Folder is edited to another.
const syncRecent = () => (entry.recent = recents.indexOf(folderPath()))

// What's left of the first match, while the cursor is at the end of a part
// it extends.
export function suggestion(): string {
  if (entry.field !== 'folder' || menu || entry.folder.at !== length(entry.folder.text)) return ''
  return pathSuggestion(entry.folder.text)
}

// Tab and Shift+Tab as in zsh (complete in tui/complete.ts).
function tab(back: boolean) {
  const r = complete(entry.folder.text, menu, back)
  menu = r.menu
  setFolder(r.text)
}

// Keys only Folder takes: Tab completes, and Shift+Tab once Tab has
// started; → or End at the end of the folder takes the suggestion.
function folderKey(k: string): boolean {
  if (k === TAB || (k === SHIFT_TAB && menu)) {
    tab(k === SHIFT_TAB)
    return true
  }
  if (k !== RIGHT && k !== END && k !== CTRL_E) return false
  const rest = suggestion()
  if (rest) setFolder(entry.folder.text + rest)
  return Boolean(rest)
}

// Under Folder while you type in it: the folders that match, the one Tab is
// on highlighted, in place of Recent.
function matchesRow(w: number): Span[] | null {
  const { part, names } = menu ?? matchesOf(entry.folder.text)
  if (!menu && !part && !entry.folder.text.endsWith('/')) return null
  return chips(names, menu ? menu.i : -1, w, { lead: fieldLabel(t('newAgent.fields.matches'), true, LABEL_COLS), empty: t('newAgent.noMatches') })
}

// ------------------------------------------------------------ keys

const MOVES = new Map([
  [UP, -1],
  [SHIFT_TAB, -1],
  [DOWN, 1],
  [TAB, 1],
  [ENTER, 1],
])
const STEPS = new Map([
  [RIGHT, 1],
  [' ', 1],
  [LEFT, -1],
])
const OPTION_COUNT: Record<ChoiceField, () => number> = {
  where: () => WHERE.length,
  branch: () => BRANCH.length,
  recent: () => recents.length,
  model: () => CHOICES.model.length,
  mode: () => CHOICES.mode.length,
  effort: () => modelEfforts(CHOICES.effort, CHOICES.model[entry.model]).length,
  chrome: () => CHOICES.chrome.length,
}

function move(n: number) {
  const fs = fields()
  entry.field = fs[Math.min(fs.length - 1, Math.max(0, fs.indexOf(entry.field) + n))]
}

// A step of a choice, wrapping. With none chosen (Recent at -1), → takes
// the first and ← the last.
function choose(f: ChoiceField, dir: number) {
  if (f === 'effort') return chooseEffort(dir)
  const n = OPTION_COUNT[f]()
  if (!n) return
  entry[f] = entry[f] < 0 ? (dir < 0 ? n - 1 : 0) : (entry[f] + dir + n) % n
  if (f === 'recent') setFolder(tilde(recents[entry.recent] ?? ''))
  if (f === 'where') [entry.branch, otherBranch] = [otherBranch, entry.branch]
  if (f === 'model') fitEffortToModel()
}

// Effort steps through only the levels the chosen model takes; entry.effort
// stays an index into the whole EFFORT list.
function chooseEffort(dir: number) {
  const can = modelEfforts(CHOICES.effort, CHOICES.model[entry.model])
  const at = can.indexOf(CHOICES.effort[entry.effort])
  const next = can[at < 0 ? 0 : (at + dir + can.length) % can.length]
  entry.effort = CHOICES.effort.indexOf(next)
}

function fitEffortToModel() {
  const at = CHOICES.effort.indexOf(fitEffort(CHOICES.model[entry.model], CHOICES.effort[entry.effort]))
  if (at >= 0) entry.effort = at
}

export function key(k: string, paste?: string): Done | undefined {
  // Typing, pasting or Tab on Folder can make it another folder than the
  // recent marked; choose('recent') sets both itself.
  const onFolder = entry.field === 'folder'
  const r = handle(k, paste)
  if (onFolder) syncRecent()
  return r
}

function handle(k: string, paste?: string): Done | undefined {
  entry.error = null
  if (k !== TAB && k !== SHIFT_TAB) menu = null
  if (paste !== undefined) {
    const files = entry.field === 'prompt' ? imageFiles(paste) : []
    if (files.length) for (const r of attachFiles(files, imagesDir('agent'))) attach(r)
    else if (isText(entry.field)) insert(entry[entry.field], oneLine(paste))
    return
  }
  if (k === ESC || k === CTRL_C) return { done: null }
  // As in Claude Code: the clipboard's image, which a terminal's paste can't
  // carry.
  if (k === CTRL_V && entry.field === 'prompt') return void attach(pasteImage(imagesDir('agent')))
  if (k === CTRL_S || (k === ENTER && entry.field === 'start')) return submit()
  if (entry.field === 'folder' && folderKey(k)) return
  if (entry.field === 'prompt' && (k === UP || k === DOWN) && promptRow(k === UP ? -1 : 1)) return
  const moveBy = MOVES.get(k)
  const stepBy = STEPS.get(k)
  const f = entry.field
  if (moveBy) move(moveBy)
  else if (isText(f)) Object.assign(entry[f], editLine(entry[f].text, entry[f].at, k))
  else if (stepBy && f !== 'start') choose(f, stepBy)
}

function insert(text: LineState, s: string) {
  Object.assign(text, insertAt(text.text, text.at, clean(s)))
}

// A pasted image goes in at the caret as its placeholder, which Backspace
// deletes whole (tui/line.ts), so no space follows it; one that couldn't
// be read says why beside Start, leaving you in the prompt.
export function attach(r: Pasted) {
  if ('error' in r) {
    entry.error = r.error
    return
  }
  const n = nextNumber(entry.images)
  entry.images.push({ n, path: r.image })
  insert(entry.prompt, placeholder(n))
}

// ------------------------------------------------------------ the spec

function refuse(f: Field, error: string): undefined {
  entry.field = f
  entry.error = error
  return undefined
}

function submit(): Done | undefined {
  const general = inDefault()
  // defaultFolder() is home when the setting's folder is gone, so it's always one.
  const cwd = general ? defaultFolder(settings()) : folderPath()
  if (!general && !isFolder(cwd)) return refuse('folder', t('newAgent.noFolder', { path: tilde(cwd) }))
  if (!entry.prompt.text.trim()) return refuse('prompt', t('newAgent.noPrompt'))
  const images = keptImages(entry.images, entry.prompt.text)
  const spec: TaskSpec = {
    kind: 'task',
    cwd,
    prompt: entry.prompt.text,
    ...(images.length ? { images } : {}),
    worktree: BRANCH[entry.branch].id === 'worktree',
    model: CHOICES.model[entry.model],
    mode: CHOICES.mode[entry.mode],
    effort: CHOICES.effort[entry.effort],
    chrome: CHOICES.chrome[entry.chrome] === 'on',
  }
  return { done: spec }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch (err) {
    // Shown beside Start; the reason is only for the log.
    log.debug('folder unreadable', { path, err })
    return false
  }
}

// The store reads a value its row doesn't have as the row's default, so a
// miss here means the form's lists and the catalog's have come apart: said,
// and the setting's default shown rather than Claude's.
function startWith() {
  const s = settings()
  for (const f of STARTS_WITH) {
    const key = `newAgent.task.${f}` as const
    const at = CHOICES[f].indexOf(s[key])
    if (at < 0) log.warn('start setting not offered', { key, value: s[key] })
    entry[f] = at >= 0 ? at : Math.max(0, CHOICES[f].indexOf(String(row(key).default)))
  }
  fitEffortToModel()
}

// ------------------------------------------------------------ drawing

// `f` is null for a note or a gap; `input` is the text field that fills the
// rest of the row, `part` the code points of it this row shows, all of them
// when left off.
// `part` is the prompt's slice a row shows; `last`, that it's the prompt's last row.
type Row = { f: Field | null; spans: Span[]; input?: TextField; ghost?: string; part?: [number, number]; last?: boolean }

function body(w: number): Row[] {
  const rows: Row[] = []
  const label = (f: Field) => fieldLabel(t(`newAgent.fields.${f}`), entry.field === f, LABEL_COLS)
  const row = (f: Field | null, spans: Span[], input?: TextField, ghost?: string) => rows.push({ f, spans, input, ghost })
  const note = (text: string) => row(null, [[`${' '.repeat(LABEL_COLS)}${text}`, fg(P.overlay1)]])
  const gap = () => row(null, [])
  promptBody(w).forEach(r => rows.push(r))
  const images = keptImages(entry.images, entry.prompt.text).length
  note(images ? t('newAgent.imagesNote', { n: images }) : t('newAgent.taskNote'))
  gap()
  row('where', [...label('where'), ...radio(WHERE, entry.where)])
  if (inDefault()) {
    // Shown, not a field: Settings › General is where it changes.
    row(null, [...label('folder'), [tilde(defaultFolder(settings())), fg(P.text)]])
    note(WHERE[entry.where].sub)
  } else {
    row('folder', label('folder'), 'folder', suggestion())
    const recent = chips(
      recents.map(p => p.split('/').pop() ?? ''),
      entry.field === 'recent' ? entry.recent : -1,
      w,
      { lead: label('recent') },
    )
    row('recent', (entry.field === 'folder' && matchesRow(w)) || recent)
  }
  gap()
  row('branch', [...label('branch'), ...radio(BRANCH, entry.branch)])
  note(BRANCH[entry.branch].sub)
  gap()
  for (const f of STARTS_WITH) row(f, [...label(f), ...select(CHOICES[f][entry[f]], entry.field === f)])
  gap()
  const lands = t('newAgent.lands')
  // An error stands in for where the agent lands, beside the Start it stopped.
  row('start', [
    ...button(t('newAgent.start'), { focused: entry.field === 'start' }),
    ['  ctrl+s', fg(P.sub)],
    entry.error ? [`   ${entry.error}`, BOLD + fg(P.peach)] : [`   ${lands}`, fg(P.overlay1)],
  ])
  return rows
}

// The prompt's rows in view, ↑ and ↓ beside its label while it has rows
// above or below them.
function promptBody(w: number): Row[] {
  const { text, at } = entry.prompt
  const starts = promptRows(w - LABEL_COLS)
  const n = starts.length
  const room = Math.min(PROMPT_ROWS, n)
  promptTop = scrollTo(promptTop, entry.field === 'prompt' ? rowOf(starts, at) : -1, room, n)
  return Array.from({ length: room }, (_, i): Row => {
    const r = promptTop + i
    const mark = i === 0 && r > 0 ? '↑' : i === room - 1 && r < n - 1 ? '↓' : ''
    const name = i === 0 ? t('newAgent.fields.prompt') : ''
    const spans: Span[] = [...fieldLabel(name, entry.field === 'prompt', LABEL_COLS - 2), [mark.padEnd(2), fg(P.overlay1)]]
    return { f: 'prompt', spans, input: 'prompt', part: [starts[r], starts[r + 1] ?? length(text)], last: r === n - 1 }
  })
}

function drawRow(r: Row, w: number): string {
  if (!r.input) return render(r.spans, w, BOX)
  const lw = r.spans.reduce((n, [s]) => n + width(s), 0)
  const { text, at } = entry[r.input]
  const chars = [...text]
  const [from, to] = r.part ?? [0, chars.length]
  // A caret on the next row's start is that row's, but at the end it's the
  // last row's: a row a trailing space wrapped is followed by an empty one.
  const here = entry.field === r.f && at >= from && (at < to || (at === to && (r.last ?? true)))
  const input = field({ text: chars.slice(from, to).join(''), at: at - from, w: w - lw, focused: here, ghost: here ? (r.ghost ?? '') : '' })
  return render(r.spans, lw, BOX) + render(input, w - lw, BOX)
}

// The first of n rows to draw in `room`, from `was`, with row `focus` among
// them: it moves only as far as it must, as a list scrolls, and never past
// the last row.
export function scrollTo(was: number, focus: number, room: number, n: number): number {
  return clampScroll(focus >= 0 ? keepInView(was, focus, focus, room) : was, n, room)
}

function draw() {
  const W = cols()
  const H = rows()
  const w = W - 2 * MARGIN_X
  // The keys keep the bottom row, so they stay put as the form changes length.
  hits = []
  const blank = render([], W, BOX)
  const lines = Array.from({ length: MARGIN_Y }, () => blank)
  const pad = render([], MARGIN_X, BOX)
  // A window under the popup's height shrinks it (the hub's popupSize), so
  // the body scrolls to keep the field you're on, which keys still reach,
  // drawn.
  const all = body(w)
  const room = Math.max(0, H - 2 * MARGIN_Y - 2)
  top = scrollTo(top, all.findIndex(r => r.f === entry.field), room, all.length)
  const shown = all.slice(top, top + room)
  for (const r of shown) {
    if (r.f) hits.push({ y: lines.length + 1, f: r.f })
    lines.push(pad + drawRow(r, w) + pad)
  }
  while (lines.length < H - MARGIN_Y - 1) lines.push(blank)
  // A refusal moves you to the field to fix; with Start scrolled off, its
  // error takes the keys' row instead.
  const error = entry.error && !shown.some(r => r.f === 'start') ? entry.error : null
  lines.push(pad + render([error ? [error, BOLD + fg(P.peach)] : [HINTS, fg(P.overlay1)]], w, BOX) + pad)
  while (lines.length < H) lines.push(blank)
  ov?.paint(lines.slice(0, H), t('hub.newAgent'))
}

// ------------------------------------------------------------ main

const IMAGES_KEPT_MS = 30 * 24 * 60 * 60 * 1000

// Closes the form, the spec saved for the hub first. A spec that can't be
// saved keeps the form open with the reason beside Start: closed, the hub
// would find no file and read it as a cancel, and what you filled in would
// be lost.
function finish(spec: TaskSpec | null) {
  if (spec && !save(spec)) return
  log.info('form closed', { ok: Boolean(spec), ...(spec ? { kind: spec.kind, where: WHERE[entry.where].id, worktree: spec.worktree } : {}) })
  ov?.quit()
  process.exit(0)
}

export function save(spec: TaskSpec, file = RESULT): boolean {
  try {
    writeAtomic(file, JSON.stringify(spec))
    return true
  } catch (err) {
    log.error('result not saved', { path: file, err })
    refuse('start', t('newAgent.notSaved', { err: err instanceof Error ? err.message : String(err) }))
    return false
  }
}

export type FormOptions = { folder?: string; recents?: string[] }

// A fresh form, in the folder given (a worktree's repo, so the
// new agent doesn't nest in another's worktree), else the newest recent,
// else Settings' Default folder.
export function form({ folder = '', recents: given = [] }: FormOptions = {}): Form {
  recents = given
  menu = null
  top = 0
  promptTop = 0
  otherBranch = BRANCH.findIndex(b => b.id === 'current')
  const s = settings()
  const start = s['newAgent.defaultFolder'] === 'projects' ? '' : folder || recents[0]
  const root = (start || defaultFolder(s)).replace(/\/\.claude\/worktrees\/.*$/, '')
  entry = {
    where: 0,
    branch: Math.max(0, BRANCH.findIndex(b => b.id === s['newAgent.task.branch'])),
    model: 0,
    mode: 0,
    effort: 0,
    chrome: 0,
    // Which recent Folder is, -1 for none, so none shows as chosen.
    recent: recents.indexOf(root),
    field: 'prompt',
    folder: { text: tilde(root), at: length(tilde(root)) },
    prompt: { text: '', at: 0 },
    error: null,
    images: [],
  }
  startWith()
  return entry
}

// The hub passes the folder and recents as JSON; anything else in it is
// left out.
function formOptions(json: string): FormOptions {
  const v: unknown = JSON.parse(json)
  if (typeof v !== 'object' || v === null) return {}
  const folder = 'folder' in v && typeof v.folder === 'string' ? v.folder : undefined
  const list = 'recents' in v && Array.isArray(v.recents) ? v.recents.filter((p): p is string => typeof p === 'string') : undefined
  return { folder, recents: list }
}

function onClick(y: number): Done | undefined {
  const h = hits.find(r => r.y === y)
  return h ? pick(h.f) : undefined
}

// The wheel over the prompt moves its caret a row, scrolling it as Up and
// Down do.
export function onWheel(y: number, dir: number) {
  if (hits.find(r => r.y === y)?.f !== 'prompt') return
  menu = null
  entry.field = 'prompt'
  promptRow(dir)
}

// Picks a field, and on Start, starts. A Tab menu ends here as it does on
// any other key, or Shift+Tab back on Folder would step its old matches.
export function pick(f: Field): Done | undefined {
  menu = null
  entry.error = null
  entry.field = f
  return f === 'start' ? submit() : undefined
}

function main() {
  const [result, opts] = process.argv.slice(2)
  if (!result || !process.stdin.isTTY) {
    console.error('newagent.ts <result file> <options json>, in a terminal; the hub runs it.')
    process.exit(1)
  }
  logCrashes(log)
  // The agents given them read them as they start; a month leaves room to
  // resume one.
  sweepImages(imagesDir('agent'), new Set(), IMAGES_KEPT_MS)
  RESULT = result
  form(formOptions(opts || '{}'))
  ov = openOverlay({ name: 'newagent', key: 'keys.newAgent', box: () => popupBox() })
  const overlay = ov
  overlay.start(data => {
    // The read as it came: tokens decodes it, keeping a character a long
    // paste cut in two for the next read, and takes an emoji as one key.
    for (const tok of tokens(data)) {
      // Its own key, Ctrl+C or a click outside the frame cancel it, as Esc does.
      if (tok.key && overlay.closes(tok.key)) return finish(null)
      const m = tok.mouse && overlay.mouse(tok.mouse)
      if (m === 'close') return finish(null)
      // The wheel sideways (a tilt, a touchpad's swipe) moves nothing here.
      if (m && wheelOf(m.button)) {
        const step = wheelStep(m.button)
        if (step) onWheel(m.y, step)
      }
      if (tok.mouse && !(m && leftPress(m))) continue
      const r = m ? onClick(m.y) : key(tok.key ?? '', tok.paste)
      // finish() exits, unless the spec couldn't be saved: then the form
      // stays, drawn with why before any later key clears it.
      if (r) {
        finish(r.done)
        break
      }
    }
    draw()
  }, draw)
}

// The hub imports POPUP; run as a program, this is the form.
if (import.meta.main) main()
