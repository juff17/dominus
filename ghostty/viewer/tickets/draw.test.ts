import assert from 'node:assert/strict'
import { test } from 'node:test'

// The fixtures' times are UTC; Jira's times show as the day they are here.
process.env.TZ = 'UTC'

import type { Agent } from '../../agents/classify.ts'
import { columnsShown, frame, shortDate, title } from './draw.ts'
import { type Setup, type TicketsState, setBoard, start } from '../../services/tickets/board.ts'
import { onKey } from './keys.ts'
import { BOARD, prefsAt } from '../../services/tickets/fixtures.test.ts'
import type { Board } from '../../services/tickets/tracker.ts'
import { visible } from '../../tui/text.ts'

const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*[mGX]/g, '')
const text = (lines: string[]): string => lines.map(plain).join('\n')
const NOW = Date.parse('2026-11-22T12:00:00Z')
const SIZE = { cols: 140, rows: 40 }

const ready: Setup = { env: { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: false }, board: '42', team: 'Payments', mcp: true, check: { state: 'ok', name: 'Me' } }
const prefs = prefsAt('~/projects')

const boardState = (b: Board = BOARD): TicketsState => {
  const s = start(ready, prefs)
  setBoard(s, structuredClone(b), NOW - 12_000)
  return s
}

test('every line is the frame’s width, and the last is the footer', () => {
  const f = frame(boardState(), SIZE, NOW)
  assert.equal(f.lines.length, SIZE.rows)
  // In cells, as the terminal counts them: a wide glyph takes two.
  for (const l of f.lines) assert.ok(visible(l) <= SIZE.cols, plain(l))
  assert.match(plain(f.lines.at(-1) ?? ''), /o\sopen\s+a\sagent/)
})

test('the board draws both lanes in Jira’s columns, its cards, and Done as a count', () => {
  const out = text(frame(boardState(), SIZE, NOW).lines)
  assert.match(out, /Unassigned {2}4/)
  assert.match(out, /Mine {2}2/)
  for (const name of ['To Do', 'In Progress', 'In Review', 'Done']) assert.ok(out.includes(name), name)
  assert.match(out, /╭─ ENG-1 story ─+ 2h ─╮/)
  assert.match(out, /ENG-1 title/)
  assert.match(out, /✓ 1 done · hidden/)
  assert.doesNotMatch(out, /ENG-9 title/)
  assert.match(out, /updated 12s ago/)
})

test('a linked agent shows on its card in the hub’s words, and an ended one says so', () => {
  const s = boardState()
  s.links = { 'ENG-4': { work: { name: 'eng-4', at: 1 } }, 'ENG-5': { work: { name: 'eng-5', at: 1 } } }
  s.agents = [{ kind: 'bg', title: 'eng-4', state: 'needs', cmd: 'which repo?' } as Agent]
  const out = text(frame(s, SIZE, NOW).lines)
  assert.match(out, /▲ Needs you · which repo\?/)
  assert.match(out, /○ ended · a starts a new agent/)
})

test('a card names its most urgent agent’s role, with a mark for each other one', () => {
  const s = boardState()
  s.links = { 'ENG-4': { work: { name: 'w', at: 1 }, review: { name: 'r', at: 2 } } }
  s.agents = [{ kind: 'bg', title: 'w', state: 'working' } as Agent, { kind: 'bg', title: 'r', state: 'needs', cmd: 'post 3 comments?' } as Agent]
  const out = text(frame(s, SIZE, NOW).lines)
  assert.match(out, /▲ Needs you · reviewer {2}✻w · …/)
})

test('the confirm asks the role, then fixes or feedback, naming the model and effort', () => {
  const s = boardState()
  onKey(s, 'a')
  assert.match(plain(frame(s, SIZE, NOW).lines.at(-1) ?? ''), /Start an agent on ENG-1:.*w\sworker\s+r\sreviewer\s+t\stester\s+esc\scancel/)
  onKey(s, 'r')
  assert.match(plain(frame(s, SIZE, NOW).lines.at(-1) ?? ''), /Start a reviewer on ENG-1 \(opus · high\): may it fix what it finds\?.*f\sfixes allowed\s+o\sfeedback only/)
  onKey(s, '\x1b')
  onKey(s, 'a')
  onKey(s, 'w')
  assert.match(plain(frame(s, SIZE, NOW).lines.at(-1) ?? ''), /Start a worker on ENG-1 in ~\/projects \(opus · medium\)\?.*y\sstart\s+n\scancel/)
})

test('at most 6 columns show, never under 24 cells, and the focused one stays in view', () => {
  assert.deepEqual(columnsShown(8, 200, 0, 0), { n: 6, w: 31, first: 0 })
  assert.equal(columnsShown(4, 80, 0, 0).n, 3)
  assert.deepEqual(columnsShown(8, 200, 7, 0).first, 2)
  assert.ok(columnsShown(4, 80, 0, 0).w >= 24)
})

test('more columns than fit say how many are hidden on each side', () => {
  const many: Board = { ...structuredClone(BOARD), columns: Array.from({ length: 8 }, (_, i) => ({ id: String(i), name: `Col ${i}`, phase: 'doing' as const, statusIds: [], started: false })) }
  const s = boardState(many)
  s.col = 7
  const out = text(frame(s, { cols: 200, rows: 40 }, NOW).lines)
  assert.match(out, /‹ 2 more/)
  s.col = 0
  assert.match(text(frame(s, { cols: 200, rows: 40 }, NOW).lines), /2 more ›/)
})

test('a full column says how many more are below', () => {
  const full: Board = { ...structuredClone(BOARD), unassigned: Array.from({ length: 9 }, (_, i) => ({ ...BOARD.unassigned[0], key: `ENG-${10 + i}` })) }
  assert.match(text(frame(boardState(full), SIZE, NOW).lines), /▾ \d more/)
})

test('a window under 80 × 24 shows only what it needs', () => {
  const out = text(frame(boardState(), { cols: 70, rows: 18 }, NOW).lines)
  assert.match(out, /Window too small/)
  assert.match(out, /needs at least 80 × 24 cells\. This window is 72 × 20/)
})

test('setup lists what’s missing and the lines to add, never a value', () => {
  const s = start({ ...ready, env: { JIRA_SITE: true, JIRA_EMAIL: false, JIRA_API_TOKEN: false, JIRA_TOKEN_KIND: false }, board: '', mcp: false, check: { state: 'idle' } }, prefs)
  assert.match(text(frame(s, SIZE, NOW).lines), /Waiting for dominusd/, 'not a guess before dominusd answers')
  s.heard = true
  const out = text(frame(s, SIZE, NOW, '~/dominus/.env').lines)
  assert.match(out, /✓ JIRA_SITE +set in \.env/)
  assert.match(out, /✗ JIRA_API_TOKEN +not set in \.env/)
  assert.match(out, /✗ Team board +not chosen/)
  assert.match(out, /! Atlassian MCP/)
  assert.match(out, /read:board-scope\.admin:jira-software/)
  assert.match(out, /~\/dominus\/\.env/)
})

test('a refused token keeps the board and says why', () => {
  const s = boardState()
  s.fetch = { state: 'failed', why: 'auth', err: 'HTTP 401 on /rest/api/3/myself', at: NOW }
  const out = text(frame(s, SIZE, NOW).lines)
  assert.match(out, /Jira refused the token \(HTTP 401/)
  assert.match(out, /board from 12s ago/)
  assert.match(out, /ENG-1 title/)
})

test('between sprints the board says so and names the next one', () => {
  const none: Board = { ...structuredClone(BOARD), sprint: null, next: { id: '9', name: 'Sprint 43', starts: '2026-12-03T00:00:00Z' }, unassigned: [], mine: [] }
  const out = text(frame(boardState(none), SIZE, NOW).lines)
  assert.match(out, /Payments has no active sprint/)
  assert.match(out, /Sprint 43, is planned to start 2026-12-03/)
})

test('the title names the team, the sprint and when it ends, and any other active sprint', () => {
  assert.deepEqual(title(boardState()), ['Tickets', 'Payments', 'Sprint 42', 'ends Dec 2', ''])
  assert.equal(shortDate('2026-12-02T00:00:00Z'), 'Dec 2')
  // A sprint ending Friday 5 pm Pacific is Saturday 01:00 UTC: Friday there.
  process.env.TZ = 'America/Los_Angeles'
  assert.equal(shortDate('2026-12-05T01:00:00.000Z'), 'Dec 4')
  assert.equal(shortDate('2026-12-05'), 'Dec 5', 'a date alone stays the day it says')
  process.env.TZ = 'UTC'
  const two = boardState({ ...structuredClone(BOARD), others: ['Hotfix'] })
  assert.equal((title(two) as string[]).at(-1), 'also active: Hotfix, not shown')
})

test('a board search with more boards than fit shows those around the one picked', () => {
  const s = boardState()
  const boards = Array.from({ length: 50 }, (_, i) => ({ id: String(i + 1), name: `Board ${i + 1}`, project: 'ENG' }))
  s.picker = { query: 'b', searched: 'b', state: 'ok', boards, sel: 25 }
  s.screen = 'picker'
  const f = frame(s, { cols: 100, rows: 30 }, NOW)
  assert.equal(f.lines.length, 30)
  const out = text(f.lines)
  assert.match(out, /▸ Board 26 /)
  assert.match(out, /▴ \d+ above/)
  assert.match(out, /▾ \d+ more/)
  assert.doesNotMatch(out, /Board 1 /)
  assert.match(out, /b on the board opens this list again/, 'the line after the list stays')
})

test('a long column shows ▴ and ▾ counts and the whole focused card, within its height', () => {
  const b = structuredClone(BOARD)
  b.unassigned = Array.from({ length: 30 }, (_, i) => ({ ...BOARD.unassigned[0], key: `ENG-${100 + i}`, title: `T${i}` }))
  b.mine = []
  const s = boardState(b)
  for (let i = 0; i < 12; i++) onKey(s, 'j')
  // Lane heights where cards plus both marks overflowed by a line before.
  for (const rows of [30, 34, 36, 38, 40, 41, 44]) {
    const lines = frame(s, { cols: 140, rows }, NOW).lines.map(plain)
    const out = lines.join('\n')
    assert.equal(lines.length, rows)
    assert.match(out, /▴ \d+ above/, `rows ${rows}`)
    assert.match(out, /▾ \d+ more/, `rows ${rows}`)
    const r = lines.findIndex(l => l.includes(' ENG-112 '))
    assert.ok(r >= 0, `rows ${rows}: focused card drawn`)
    assert.match(lines[r + 3] ?? '', /╰/, `rows ${rows}: focused card whole`)
  }
})
