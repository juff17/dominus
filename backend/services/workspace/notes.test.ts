import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent } from '../../agents/classify.ts'

const TMP = mkdtempSync(join(tmpdir(), 'notes-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
const SETTINGS = join(TMP, 'settings.json')
process.env.AGENT_HUB_SETTINGS = SETTINGS
process.env.AGENT_HUB_TABS_SOCKET = 'notes-test-tabs'
const { TABS_SOCKET } = await import('../../core/paths.ts')
const { DETAIL_MOST, MESSAGE_MOST, dropNote, editNote, oneLine, readNotes, writeNote } = await import('./notes.ts')
const { agentOf } = await import('../../agents/owner.ts')

const NOTES = join(TMP, 'notes')
const HOUR = 3_600_000
const MIN = 60 * 1000

test('a note is one file, named for its moment and pid, in the shape the inbox reads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  try {
    const n = writeNote('acme/api !412', 'Pipeline failed\non test:unit', { session: 's-1', pane: '%4', pid: 4821 }, {}, dir, 1_764_851_200_123)
    assert.match(n.file, /^1764851200123\d{6}-4821$/)
    assert.deepEqual(readdirSync(dir), [`${n.file}.json`])
    assert.equal(statSync(join(dir, `${n.file}.json`)).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, `${n.file}.json`), 'utf8')), { title: 'acme/api !412', message: 'Pipeline failed on test:unit', at: 1_764_851_200_123, session: 's-1', pane: '%4' })
    assert.equal(writeNote('t', 'x'.repeat(MESSAGE_MOST + 9), { session: 's', pane: '', pid: 1 }, {}, dir).message.length, MESSAGE_MOST)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a note keeps a one-line detail and a web link, and drops a link that is not one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  try {
    const to = { session: 's', pane: '', pid: 1 }
    const n = writeNote('app main', 'Pipeline passed', to, { detail: 'passed "CI"\non main', url: 'https://ci.example/runs/7' }, dir, 1_764_851_200_123)
    assert.deepEqual([n.detail, n.url], ['passed "CI" on main', 'https://ci.example/runs/7'])
    assert.equal(writeNote('t', 'm', to, { detail: 'd'.repeat(DETAIL_MOST + 3) }, dir).detail?.length, DETAIL_MOST)
    const bare = writeNote('t', 'm', to, { detail: ' ', url: 'javascript:alert(1)' }, dir)
    assert.deepEqual([bare.detail, bare.url], [undefined, undefined])
    const read = readNotes(1_764_851_200_123, dir).find(x => x.file === n.file)
    assert.deepEqual([read?.detail, read?.url], ['passed "CI" on main', 'https://ci.example/runs/7'])
    writeFileSync(join(dir, 'bad.json'), JSON.stringify({ title: 't', message: 'm', url: 'file:///etc/passwd', at: 1_764_851_200_123 }))
    assert.equal(readNotes(1_764_851_200_123, dir).find(x => x.file === 'bad')?.url, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a changed note is new again, and one that has expired says it was not changed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  try {
    const at = 1_764_851_200_123
    const n = writeNote('API down', 'It times out', { session: 's', pane: '', pid: 1 }, {}, dir, at)
    assert.equal(editNote(n.file, 'API and orders down', 'Both time out', '', dir, at + MIN), true)
    assert.deepEqual(readNotes(at + MIN, dir).map(x => [x.title, x.at]), [['API and orders down', at + MIN]])
    assert.deepEqual(readNotes(at + 24 * HOUR, dir), [])
    assert.equal(editNote(n.file, 'All down', 'Everything times out', '', dir, at + 24 * HOUR), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('one line: control characters and line separators become spaces', () => {
  assert.equal(oneLine(' a\r\n\tb\u2028c\u0007 '), 'a b c')
})

test('readNotes: oldest file first, expired and time-less notes removed, broken ones kept and hidden', () => {
  rmSync(NOTES, { recursive: true, force: true })
  mkdirSync(NOTES, { recursive: true })
  const now = 1_800_000_000_000
  const put = (name: string, text: string | object) => writeFileSync(join(NOTES, name), typeof text === 'string' ? text : JSON.stringify(text))
  put('b.json', { message: 'B', at: now - 10 * MIN })
  put('a.json', { message: 'A', at: String(now - 20 * MIN) })
  put('edge.json', { message: 'exactly the limit', at: now - 30 * MIN })
  put('old.json', { message: 'old', at: now - 30 * MIN - 1 })
  put('none.json', { message: 'no time' })
  put('empty.json', '')
  put('other.txt', 'x')
  const notes = readNotes(now, NOTES)
  assert.deepEqual(
    notes.map(n => [n.file, n.message, n.at]),
    [
      ['a', 'A', now - 20 * MIN],
      ['b', 'B', now - 10 * MIN],
      ['edge', 'exactly the limit', now - 30 * MIN],
    ],
  )
  assert.deepEqual(readdirSync(NOTES).sort(), ['a.json', 'b.json', 'edge.json', 'empty.json', 'other.txt'])
  rmSync(NOTES, { recursive: true, force: true })
  assert.deepEqual(readNotes(now, NOTES), [])
})

test('readNotes follows Settings’ tray.noteMins, and an old tray.noteHours carries over', () => {
  mkdirSync(NOTES, { recursive: true })
  const now = 1_800_000_000_000
  writeFileSync(join(NOTES, 'n.json'), JSON.stringify({ message: 'two hours', at: now - 2 * HOUR }))
  writeFileSync(SETTINGS, JSON.stringify({ 'tray.noteMins': 90 }))
  try {
    assert.deepEqual(readNotes(now, NOTES), [])
    assert.equal(existsSync(join(NOTES, 'n.json')), false)
    writeFileSync(join(NOTES, 'm.json'), JSON.stringify({ message: 'two hours', at: now - 2 * HOUR }))
    writeFileSync(SETTINGS, JSON.stringify({ 'tray.noteHours': 3 }))
    assert.equal(readNotes(now, NOTES).length, 1, 'three hours, from the old setting, keeps it')
  } finally {
    rmSync(SETTINGS, { force: true })
  }
})

test('dropNote removes the note, and one already gone is only logged', () => {
  mkdirSync(NOTES, { recursive: true })
  writeFileSync(join(NOTES, 'n.json'), '{}')
  dropNote('n', NOTES)
  assert.equal(existsSync(join(NOTES, 'n.json')), false)
  assert.doesNotThrow(() => dropNote('n', NOTES))
})

test('a pane names a session only on the tab server: one from another tmux server is some other tab', () => {
  const tab = { id: 'tab', pane: { pane: '%3', tab: 1 } } as Pick<Agent, 'id' | 'pane'>
  const agentFor = (tmux?: string) => agentOf([tab], 'gone', '%3', tmux)?.id ?? ''
  assert.equal(agentFor(), 'tab', 'a writer that did not say which server')
  assert.equal(agentFor(`/tmp/tmux-1000/${TABS_SOCKET},4242,0`), 'tab')
  assert.equal(agentFor(`/tmp/tmux-1000/${TABS_SOCKET}-layout,4343,1`), '')
})

test('a kept note outlives tray.noteMins, for a week', () => {
  const dir = join(TMP, 'kept')
  const now = Date.now()
  const { file: id } = writeNote('main failed', 'api', { session: '', pane: '', pid: 1 }, { isKept: true }, dir, now)
  assert.ok(readNotes(now + 6 * 24 * 3600_000, dir).some(n => n.file === id))
  assert.ok(!readNotes(now + 8 * 24 * 3600_000, dir).some(n => n.file === id))
})
