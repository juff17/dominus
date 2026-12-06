// frame(state, size, now) → the lines inside the Tickets overlay's frame and
// its title. Pure: it reads nothing but its arguments, so a test can draw
// any state.

import { time } from '../../core/coerce.ts'
import { t } from '../../core/text.ts'
import { type Hint, hintSpans } from '../../tui/chrome.ts'
import { type BoxLine, type HeaderTitle, card, field, laneHeader } from '../../tui/controls.ts'
import type { Size } from '../../tui/overlay.ts'
import { ACCENT, BOLD, ITALIC, type Line, P, STATE, type Span, ago, bg, clean, fg, render, split, width } from '../../tui/term.ts'
import { JIRA_KEYS } from '../../settings/env.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import { ROLE_KEYS } from './keys.ts'
import { type Confirm, LANES, type Setup, type TicketsState, agentOf, agentsOf, columnTickets, laneTickets, missing, pickable } from '../../services/tickets/board.ts'
import type { Phase, Ticket, Why } from '../../services/tickets/tracker.ts'
import { TONE_COLOR } from '../shared/note.ts'

export type { Size }
export type Frame = { lines: string[]; title: HeaderTitle; firstCol: number }

// Narrower than this a card can't hold its key and summary; under this the
// popup only says it needs more room.
export const MIN_COL = 24
export const MAX_COLS = 6
export const MIN_SIZE = { cols: 80, rows: 24 }
const GAP = 2
const CARD_ROWS = 4

const LANE = bg(P.mantle)
const BASE = bg(P.base)
const PHASE_COLOR: Record<Phase, string> = { todo: P.sub, doing: P.blue, done: P.green }

const blank = (w: number, fill = LANE): string => render([], w, fill)
const centred = (spans: Line, w: number, fill = LANE): string => {
  const used = spans.reduce((n, [s]) => n + width(s), 0)
  return render([[' '.repeat(Math.max(0, Math.floor((w - used) / 2)))], ...spans], w, fill)
}

// How many columns show, at equal widths, and which come first.
export function columnsShown(total: number, cols: number, focused: number, first: number): { n: number; w: number; first: number } {
  const inner = cols - 2
  const n = Math.max(1, Math.min(MAX_COLS, total, Math.floor((inner + GAP) / (MIN_COL + GAP))))
  let from = Math.max(0, Math.min(first, total - n))
  if (focused < from) from = focused
  if (focused >= from + n) from = focused - n + 1
  return { n, w: Math.floor((inner - (n - 1) * GAP) / n), first: from }
}

const ARROW: Record<string, string> = { highest: '⇈', high: '↑', medium: '→', low: '↓', lowest: '⇊' }

// The card's last line: its most urgent agent in the hub's words and
// colours, named by role unless it's the worker, then a glyph and key for
// each other live agent (`✻w`, `●t`); else its priority and parent, quiet.
function bottomLine(s: TicketsState, x: Ticket): { line: Span[]; needs: boolean } {
  const [lead, ...others] = agentsOf(s, x.key)
  if (lead) {
    const look = STATE[lead.agent.state]
    const role = lead.role === Role.Work ? '' : ` · ${t(`tickets.roles.${lead.role}`)}`
    const marks: Span[] = others.map(o => [`  ${STATE[o.agent.state].glyph}${ROLE_KEYS[o.role]}`, BOLD + fg(STATE[o.agent.state].color)])
    const cmd = lead.agent.cmd ? ` · ${clean(lead.agent.cmd)}` : ''
    const line: Span[] = [[`${look.glyph} ${look.name}`, BOLD + fg(look.color)], [role, fg(look.color)], ...marks, [cmd, fg(look.color)]]
    return { line, needs: agentsOf(s, x.key).some(a => a.agent.state === 'needs') }
  }
  if (s.links[x.key]) return { line: [[`○ ${t('tickets.card.ended')}`, fg(P.overlay1)]], needs: false }
  const prio = x.priority ? `${ARROW[x.priority.toLowerCase()] ?? '·'} ${x.priority}` : ''
  return { line: [[[prio, x.parent].filter(Boolean).join(' · '), fg(P.sub)]], needs: false }
}

function ticketCard(s: TicketsState, x: Ticket, w: number, on: boolean, now: number): string[] {
  const { line, needs } = bottomLine(s, x)
  const when = time(x.updated)
  const points = x.points !== undefined ? t('tickets.card.points', { n: x.points }) : ''
  const right = [points, when ? ago(when, now) : ''].filter(Boolean).join(' · ')
  const title: Span[] = [
    [` ${x.key}`, BOLD + fg(on ? ACCENT : P.text)],
    [x.type ? ` ${clean(x.type)} ` : ' ', fg(P.sub)],
  ]
  const lines: BoxLine[] = [[[clean(x.title), BOLD + fg(P.text)]], line]
  // The card in focus, then one whose agent needs you, then the rest.
  const border = on ? ACCENT : needs ? P.peach : P.surface1
  return card(title, right ? [[` ${right} `, fg(P.sub)]] : [], lines, w, { border, fill: on ? bg(P.surface0) : bg(P.base), under: LANE })
}

const doneRow = (x: Ticket, w: number, on: boolean, now: number): string => {
  const when = time(x.updated)
  return split(
    [
      [on ? '▌' : ' ', fg(ACCENT)],
      ['✓ ', fg(P.green)],
      [`${x.key} `, fg(P.sub)],
      [clean(x.title), fg(P.text)],
    ],
    [[when ? ` ${ago(when, now)} ` : '', fg(P.sub)]],
    w,
    on ? bg(P.surface0) : LANE,
  )
}

// One column of one lane, `h` rows tall, every row `w` wide.
function column(s: TicketsState, lane: number, col: number, w: number, h: number, now: number): string[] {
  const b = s.board
  if (!b) return []
  const c = b.columns[col]
  const tickets = columnTickets(b, lane, col)
  const out: string[] = []
  if (c.phase === 'done' && !s.prefs.showDone) {
    if (tickets.length) out.push(render([[' ✓ ', fg(P.green)], [t('tickets.board.doneHidden', { n: tickets.length }), fg(P.overlay1)]], w, LANE))
  } else {
    const focused = s.lane === lane && s.col === col
    const tall = c.phase === 'done' ? 1 : CARD_ROWS
    // As many cards as fit with a line for each ▴ or ▾ that shows, the
    // focused one always among them.
    const span = (room: number) => {
      const from = focused ? Math.max(0, Math.min(s.row - room + 1, tickets.length - room)) : 0
      const marks = (from > 0 ? 1 : 0) + (tickets.length - from - room > 0 ? 1 : 0)
      return { from, used: room * tall + marks }
    }
    let room = Math.max(1, Math.min(tickets.length, Math.floor(h / tall)))
    while (room > 1 && span(room).used > h) room--
    const { from } = span(room)
    tickets.slice(from, from + room).forEach((x, i) => {
      const on = focused && from + i === s.row && pickable(s, col)
      if (tall === 1) out.push(doneRow(x, w, on, now))
      else out.push(...ticketCard(s, x, w, on, now))
    })
    const below = tickets.length - from - room
    if (from > 0) out.unshift(render([[` ▴ ${t('tickets.board.above', { n: from })}`, fg(P.sub)]], w, LANE))
    if (below > 0) out.push(render([[` ▾ ${t('tickets.board.more', { n: below })}`, fg(P.sub)]], w, LANE))
  }
  while (out.length < h) out.push(blank(w))
  return out.slice(0, h)
}

function lane(s: TicketsState, i: number, shown: { n: number; w: number; first: number }, cols: number, h: number, now: number): string[] {
  const b = s.board
  if (!b) return []
  const on = s.lane === i
  const all = laneTickets(b, i)
  const name = t(`tickets.lanes.${LANES[i]}`)
  const out = [render([[on ? '▌' : ' ', fg(ACCENT)], [name, BOLD + fg(on ? ACCENT : P.sub)], [`  ${all.length}`, fg(P.overlay1)]], cols, LANE)]
  const idx = Array.from({ length: shown.n }, (_, k) => shown.first + k)
  const gap = ' '.repeat(GAP)
  const join = (parts: string[]) => `${LANE} ${parts.join(`${LANE}${gap}`)}${blank(cols - 1 - shown.n * shown.w - (shown.n - 1) * GAP)}`
  // The focused column's header is lit, so the focus shows even on a column
  // with no card to light.
  const header = (k: number) => {
    const col = b.columns[k]
    const color = on && k === s.col ? ACCENT : PHASE_COLOR[col.phase]
    return laneHeader({ glyph: '', color, name: col.name }, columnTickets(b, i, k).length, shown.w)
  }
  out.push(join(idx.map(header)))
  const body = h - 2
  if (!all.length) {
    const msg = render([[` ${t(`tickets.empty.${LANES[i]}`)}`, ITALIC + fg(P.overlay1)]], cols, LANE)
    out.push(msg, ...Array.from({ length: Math.max(0, body - 1) }, () => blank(cols)))
    return out.slice(0, h)
  }
  const colLines = idx.map(k => column(s, i, k, shown.w, body, now))
  for (let r = 0; r < body; r++) out.push(join(colLines.map(c => c[r])))
  return out
}

function hintsFor(s: TicketsState): Hint[] {
  const H = (k: string) => t(`tickets.keys.${k}`)
  if (s.screen === 'setup') {
    const ready = !missing(s.setup).length && s.setup.check.state === 'ok'
    // b picks a board once .env has what the search needs.
    const board: Hint[] = missing({ ...s.setup, board: 'x' }).length ? [] : [['b', H('board')]]
    const open: Hint[] = ready ? [['↵', H('openBoard')]] : []
    return [['e', H('env')], ['s', H('settings')], ...board, ['R', H('check')], ...open, ['esc', H('close')]]
  }
  if (s.screen === 'picker') {
    const typed = s.picker && s.picker.query.trim() !== s.picker.searched
    return [['↑↓', H('pickBoard')], ['↵', typed ? H('search') : H('choose')], ['esc', H('cancel')]]
  }
  return [
    ['←→', H('column')],
    ['↑↓', H('card')],
    ['tab', H('lane')],
    ['o', H('open')],
    ['a', H('agent')],
    ['↵', H('go')],
    ['R', H('refresh')],
    ['b', H('board')],
    ['s', H('settings')],
  ]
}

const ROLE_HINT: Record<Role, string> = { work: 'worker', review: 'reviewer', test: 'tester' }

// The question a start asks, and the keys that answer it.
function asking(s: TicketsState, c: Confirm): { ask: string; keys: Hint[] } {
  const K = (k: string) => t(`tickets.keys.${k}`)
  if (c.step === 'role') {
    // A role that has a live agent goes to it rather than starting another.
    const keys = ROLES.map((r): Hint => [ROLE_KEYS[r], agentOf(s, c.key, r) ? `${K(ROLE_HINT[r])} ↗` : K(ROLE_HINT[r])])
    return { ask: t('tickets.confirm.role', { key: c.key }), keys: [...keys, ['esc', K('cancel')]] }
  }
  const p = s.prefs.roles[c.role]
  const words = { key: c.key, role: t(`tickets.roles.${c.role}`), folder: s.prefs.folder, model: p.model, effort: p.effort }
  if (c.step === 'mode') return { ask: t('tickets.confirm.mode', words), keys: [['f', K('fix')], ['o', K('feedback')], ['esc', K('cancel')]] }
  return { ask: t('tickets.confirm.start', words), keys: [['y', K('start')], ['n', K('cancel')]] }
}

function footer(s: TicketsState, cols: number): string {
  if (s.confirm) {
    const { ask, keys } = asking(s, s.confirm)
    // Only the worker writes to the tracker, so only it needs the MCP to.
    const writes = s.confirm.step === 'start' && s.confirm.role === Role.Work
    const warn = writes && s.setup.mcp === false ? `  ${t('tickets.confirm.noMcp')}` : ''
    return split(
      [
        [` ${ask}`, BOLD + fg(P.text)],
        [warn, fg(P.yellow)],
      ],
      [...hintSpans(keys), [' ', '']],
      cols,
      bg(P.surface0),
    )
  }
  const note: Span[] = s.note ? [[` ${s.note.text}`, fg(TONE_COLOR[s.note.tone])]] : []
  return split(note, [...hintSpans(hintsFor(s), { noBreak: true }), [' ', '']], cols, BASE)
}

function statusText(s: TicketsState, now: number): Span[] {
  const f = s.fetch
  if (f.state === 'loading') return [[t('tickets.status.refreshing'), fg(P.blue)]]
  if (f.state === 'failed') {
    const text = s.fetchedAt ? t('tickets.status.lastGood', { ago: ago(s.fetchedAt, now) }) : t('tickets.status.notLoaded')
    return [[text, fg(f.why === 'auth' ? P.red : P.yellow)]]
  }
  return s.fetchedAt ? [[t('tickets.status.updated', { ago: ago(s.fetchedAt, now) }), fg(P.overlay1)]] : []
}

// What the banner offers to do about it: settings for a refused token, the
// wait for Jira's limit, a retry for anything else.
const BANNER_HINT: Partial<Record<Why, string>> = { auth: 'tickets.banner.authHint', limited: 'tickets.banner.waitHint' }

function banner(s: TicketsState): Span[] | null {
  const f = s.fetch
  if (f.state !== 'failed') return null
  const words: Record<string, string> = {
    auth: t('tickets.banner.auth', { status: f.err ?? '' }),
    limited: t('tickets.banner.limited', { secs: f.retryAfter ?? 30 }),
    missing: t('tickets.banner.missing', { what: f.err ?? '' }),
    failed: t('tickets.banner.failed', { err: f.err ?? '' }),
  }
  const bad = f.why === 'auth'
  const color = bad ? P.red : P.yellow
  const hint = BANNER_HINT[f.why ?? 'failed'] ?? 'tickets.banner.retryHint'
  return [[bad ? ' ✗ ' : ' ! ', BOLD + fg(color)], [words[f.why ?? 'failed'], fg(color)], [`  ${t(hint)}`, fg(P.sub)]]
}

function boardBody(s: TicketsState, cols: number, rows: number, now: number): { lines: string[]; firstCol: number } {
  const b = s.board
  const lines: string[] = []
  if (!b) {
    lines.push(blank(cols))
    const msg = s.fetch.state === 'failed' ? t('tickets.board.notLoaded') : t('tickets.board.loading')
    while (lines.length < Math.floor(rows / 2)) lines.push(blank(cols))
    lines.push(centred([[msg, fg(P.sub)]], cols))
    const ban = banner(s)
    if (ban) lines.push(centred(ban, cols))
    return { lines, firstCol: 0 }
  }
  const shown = columnsShown(b.columns.length, cols, s.col, s.firstCol)
  const hiddenRight = b.columns.length - shown.first - shown.n
  lines.push(
    split(
      [[shown.first ? ` ‹ ${t('tickets.board.hidden', { n: shown.first })}` : '', BOLD + fg(ACCENT)]],
      [...statusText(s, now), [hiddenRight > 0 ? `  ${t('tickets.board.hidden', { n: hiddenRight })} ›` : '', BOLD + fg(ACCENT)], [' ', '']],
      cols,
      LANE,
    ),
  )
  const ban = banner(s)
  if (ban) lines.push(render(ban, cols, bg(P.base)))
  if (!b.sprint) {
    const left = rows - lines.length
    const words: Line[] = [
      [[t('tickets.noSprint.title', { board: b.name }), BOLD + fg(P.text)]],
      [[b.next ? t('tickets.noSprint.next', { name: b.next.name, date: isoDay(b.next.starts ?? '') }) : t('tickets.noSprint.none'), fg(P.sub)]],
      [[t('tickets.noSprint.after'), fg(P.sub)]],
    ]
    const top = Math.max(0, Math.floor((left - words.length) / 2))
    for (let i = 0; i < top; i++) lines.push(blank(cols))
    for (const w of words) lines.push(centred(w, cols))
    while (lines.length < rows) lines.push(blank(cols))
    return { lines, firstCol: shown.first }
  }
  const avail = rows - lines.length
  const top = Math.floor(avail / 2)
  lines.push(...lane(s, 0, shown, cols, top, now), ...lane(s, 1, shown, cols, avail - top, now))
  return { lines, firstCol: shown.first }
}

const mark = (ok: boolean | null, warn = false): Span => (ok ? [' ✓ ', BOLD + fg(P.green)] : warn ? [' ! ', BOLD + fg(P.yellow)] : [' ✗ ', BOLD + fg(P.red)])

// The fixed lines setup asks you to put in .env: never the file's own values.
const ENV_TEMPLATE = [
  '# in .env (install copied it from .env.example):',
  'JIRA_SITE=https://<site>.atlassian.net',
  'JIRA_EMAIL=you@company.com',
  'JIRA_API_TOKEN=          # a scoped token with:',
  '#   read:jira-work  read:jira-user  read:project:jira',
  '#   read:board-scope:jira-software  read:board-scope.admin:jira-software',
  '#   read:sprint:jira-software  read:issue-details:jira  read:jql:jira',
  '#   write:comment:jira  write:attachment:jira   (the comments you approve)',
  'JIRA_TOKEN_KIND=scoped   # scoped | classic',
]

// The MCP row's words: still asking, found, or not there.
const MCP_WORDS = { null: 'tickets.setup.mcpChecking', true: 'tickets.setup.mcpOk', false: 'tickets.setup.mcpMissing' } as const

// The /myself check's row: its mark, what it says and its colour.
function checkLook(c: Setup['check']): { mark: Span; text: string; color: string } {
  if (c.state === 'ok') return { mark: mark(true), text: t('tickets.setup.checked', { name: c.name ?? '' }), color: P.green }
  if (c.state === 'failed') {
    const key = c.why === 'auth' ? 'tickets.setup.checkAuth' : 'tickets.setup.checkFailed'
    return { mark: mark(false), text: t(key, { err: c.err ?? '' }), color: P.red }
  }
  const text = c.state === 'running' ? t('tickets.setup.checking') : t('tickets.setup.checkIdle')
  return { mark: [' … ', fg(P.sub)], text, color: P.sub }
}

function setupBody(s: TicketsState, cols: number, envPath: string): string[] {
  const u = s.setup
  const gone = missing(u)
  const lines: string[] = [blank(cols, BASE)]
  // Not "not set in .env" before dominusd has said: that would send you to
  // fix a file that may be right.
  if (!s.heard) {
    lines.push(render([[` ${t('tickets.setup.waiting')}`, fg(P.sub)]], cols, BASE))
    return lines
  }
  const row = (m: Span, label: string, value: string, tone = P.sub) => render([m, [label.padEnd(18), fg(P.text)], [value, fg(tone)]], cols, BASE)
  lines.push(render([[gone.length ? ` ${t('tickets.setup.needs')}` : ` ${t('tickets.setup.ready')}`, BOLD + fg(ACCENT)]], cols, BASE))
  lines.push(render([[` ${t('tickets.setup.intro', { path: envPath })}`, fg(P.sub)]], cols, BASE), blank(cols, BASE))
  for (const k of JIRA_KEYS.filter(k => k !== 'JIRA_TOKEN_KIND')) {
    lines.push(row(mark(u.env[k]), k, u.env[k] ? t('tickets.setup.set') : t('tickets.setup.notSet')))
  }
  lines.push(row(mark(!!u.board), t('tickets.setup.board'), u.board ? t('tickets.setup.boardId', { id: u.board }) : t('tickets.setup.boardNone')))
  lines.push(row(mark(u.mcp, u.mcp !== true), t('tickets.setup.mcp'), t(MCP_WORDS[String(u.mcp) as keyof typeof MCP_WORDS])))
  const c = u.check
  if (!gone.length) {
    const look = checkLook(c)
    lines.push(row(look.mark, t('tickets.setup.check'), look.text, look.color))
  }
  // The template and scopes, when a .env value is missing or Jira refused it.
  if (gone.some(k => k.startsWith('JIRA_')) || c.why === 'auth') {
    lines.push(blank(cols, BASE))
    for (const l of ENV_TEMPLATE) lines.push(render([['   '], [l, fg(l.startsWith('#') ? P.overlay1 : P.text)]], cols, BASE))
  }
  return lines
}

function pickerBody(s: TicketsState, cols: number, rows: number): string[] {
  const p = s.picker
  if (!p) return []
  const lines: string[] = [blank(cols, BASE)]
  lines.push(render([[` ${t('tickets.picker.heading')}`, BOLD + fg(ACCENT)]], cols, BASE))
  const label = ` ${t('tickets.picker.name')} `
  lines.push(render([[label, fg(P.sub)], ...field({ text: p.query, w: Math.max(10, cols - width(label) - 2) })], cols, BASE), blank(cols, BASE))
  if (p.state === 'loading') lines.push(render([[`   ${t('tickets.picker.searching', { query: p.searched })}`, fg(P.blue)]], cols, BASE))
  else if (p.state === 'failed') {
    const why = t(p.why === 'auth' ? 'tickets.picker.auth' : 'tickets.picker.failed', { err: p.err ?? '' })
    lines.push(render([[`   ${why}`, fg(P.red)]], cols, BASE))
  }
  else if (!p.boards.length) lines.push(render([[`   ${t('tickets.picker.none', { query: p.searched })}`, ITALIC + fg(P.overlay1)]], cols, BASE))
  else {
    // A search finds up to 50: those that don't fit go above and below the
    // one picked, as a column's cards do, the line after the list kept.
    const room = Math.max(1, rows - lines.length - 2)
    const fit = p.boards.length <= room ? p.boards.length : Math.max(1, room - 2)
    const from = Math.max(0, Math.min(p.sel - Math.floor(fit / 2), p.boards.length - fit))
    const below = p.boards.length - from - fit
    if (from > 0) lines.push(render([[`   ▴ ${t('tickets.board.above', { n: from })}`, fg(P.sub)]], cols, BASE))
    p.boards.slice(from, from + fit).forEach((x, j) => {
      const i = from + j
      const on = i === p.sel
      lines.push(
        render(
          [
            [on ? ' ▸ ' : '   ', fg(ACCENT)],
            [x.name.padEnd(32), (on ? BOLD : '') + fg(on ? ACCENT : P.text)],
            [t('tickets.picker.row', { project: x.project || '—', id: x.id }), fg(P.sub)],
          ],
          cols,
          on ? bg(P.surface0) : BASE,
        ),
      )
    })
    if (below > 0) lines.push(render([[`   ▾ ${t('tickets.board.more', { n: below })}`, fg(P.sub)]], cols, BASE))
  }
  lines.push(blank(cols, BASE), render([[` ${t('tickets.picker.after')}`, fg(P.overlay1)]], cols, BASE))
  return lines
}

export function title(s: TicketsState): HeaderTitle {
  const b = s.board
  if (s.screen === 'picker') return [t('tickets.title'), t('tickets.picker.title')]
  if (s.screen === 'setup' || !b) return [t('tickets.title'), s.screen === 'setup' ? t('tickets.setup.title') : '']
  const team = s.setup.team || b.name
  const sprint = b.sprint ? [b.sprint.name, b.sprint.ends ? t('tickets.ends', { date: shortDate(b.sprint.ends) }) : ''] : [t('tickets.noSprint.short')]
  const others = b.others.length ? t('tickets.alsoActive', { names: b.others.join(', ') }) : ''
  return [t('tickets.title'), team, ...sprint, others]
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// A time Jira gives (an instant, in its own zone, often UTC) as the day it
// is here: a sprint ending Friday 5 pm Pacific is 01:00 Saturday in UTC. A
// date alone is a calendar day, and stays the one it says.
const localDay = (iso: string): Date | null => {
  if (!/T\d/.test(iso)) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}
export const shortDate = (iso: string): string => {
  const d = localDay(iso)
  if (d) return `${MONTHS[d.getMonth()]} ${d.getDate()}`
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : iso
}
const isoDay = (iso: string): string => {
  const d = localDay(iso)
  return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : iso.slice(0, 10)
}

export function frame(s: TicketsState, size: Size, now: number, envPath = '.env'): Frame {
  const { cols, rows } = size
  if (cols < MIN_SIZE.cols - 2 || rows < MIN_SIZE.rows - 2) {
    const lines = Array.from({ length: rows }, () => blank(cols, BASE))
    const mid = Math.max(0, Math.floor(rows / 2) - 1)
    lines[mid] = centred([[t('tickets.tooSmall.title'), BOLD + fg(ACCENT)]], cols, BASE)
    const need = t('tickets.tooSmall.need', { cols: MIN_SIZE.cols, rows: MIN_SIZE.rows, now: `${cols + 2} × ${rows + 2}` })
    if (mid + 1 < rows) lines[mid + 1] = centred([[need, fg(P.sub)]], cols, BASE)
    return { lines, title: t('tickets.title'), firstCol: s.firstCol }
  }
  const bodyRows = rows - 1
  let body: string[]
  let firstCol = s.firstCol
  if (s.screen === 'setup') body = setupBody(s, cols, envPath)
  else if (s.screen === 'picker') body = pickerBody(s, cols, bodyRows)
  else {
    const r = boardBody(s, cols, bodyRows, now)
    body = r.lines
    firstCol = r.firstCol
  }
  const fill = s.screen === 'board' ? LANE : BASE
  while (body.length < bodyRows) body.push(blank(cols, fill))
  return { lines: [...body.slice(0, bodyRows), footer(s, cols)], title: title(s), firstCol }
}
