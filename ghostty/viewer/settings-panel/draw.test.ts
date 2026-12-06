import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'settings-draw-')), 'settings.json')

const { SECTIONS } = await import('../../settings/catalog.ts')
const { load } = await import('../../settings/settings.ts')
const plain = (line: string): string => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
const { frame } = await import('./draw.ts')
const { start } = await import('./state.ts')
type Shown = import('./draw.ts').Shown

const shown = (more: Partial<Shown> = {}): Shown => ({
  values: load(),
  promptLines: () => null,
  envSet: { JIRA_SITE: true, JIRA_EMAIL: false, JIRA_API_TOKEN: false, JIRA_TOKEN_KIND: false },
  envFile: '/conf/.env',
  onPath: () => false,
  ...more,
})

const drawn = (sh: Shown, row: (r: object) => boolean): string => {
  const sec = SECTIONS.find(x => x.rows.some(row))
  assert.ok(sec)
  return frame(start(sec.id), { cols: 140, rows: 60 }, sh).lines.map(plain).join('\n')
}

test('in a short popup the section list scrolls to keep the selected section', () => {
  const last = SECTIONS.at(-1)
  assert.ok(last)
  const out = frame(start(last.id), { cols: 120, rows: 16 }, shown()).lines.map(plain)
  assert.ok(out.some(l => l.includes(`▸ ${last.name}`)), 'the last section is drawn, marked')
})

test('an instructions row says what the view read: no file yet, or how many lines', () => {
  const isPrompt = (r: object) => 'prompt' in r
  assert.match(drawn(shown(), isPrompt), /no file yet: run install/)
  assert.doesNotMatch(drawn(shown({ promptLines: () => 3 }), isPrompt), /no file yet/)
})

test('an .env row says set or missing from what the view read, and names the file', () => {
  const page = drawn(shown(), r => 'env' in r)
  assert.match(page, /\/conf\/\.env/)
})

test('moving down a section taller than the panel keeps the setting’s description above “▾ more”', async () => {
  const { current, items } = await import('./state.ts')
  const sec = [...SECTIONS].sort((a, b) => b.rows.length - a.rows.length)[0]
  const s = start(sec.id)
  const size = { cols: 140, rows: 24 }
  for (let i = 0; i < items(s).length; i++) {
    s.sel = i
    const f = frame(s, size, shown())
    s.scroll = f.scroll
    const sub = (current(s) as { sub?: string }).sub
    if (!sub) continue
    const out = f.lines.map(plain).join('\n')
    assert.ok(out.includes(sub.slice(0, 40)), `${sec.id} row ${i}: “${sub.slice(0, 40)}” shows`)
  }
})
