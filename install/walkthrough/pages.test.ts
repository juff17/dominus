import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { loadAnswers, saveAnswers } from './answers.ts'
import { type Current, type Prompts, runPages } from './pages.ts'

const now: Current = {
  desktop: true,
  editor: 'code',
  editors: [{ value: 'code', name: 'VS Code' }],
  restartStopped: false,
  folder: '',
  sandbox: false,
}

function fake(answers: { desktop: boolean; editor: string; restart: boolean; folder: string; sandbox?: boolean }) {
  const shown: { pages: string[]; desktop?: boolean; select?: unknown } = { pages: [] }
  const ask: Prompts = {
    select: async c => {
      shown.select = c.default
      return answers.editor as never
    },
    confirm: async c => {
      if (/desktop app/.test(c.message)) {
        shown.desktop = c.default
        return answers.desktop
      }
      return /sandbox/.test(c.message) ? (answers.sandbox ?? false) : answers.restart
    },
    input: async c => {
      const v = answers.folder === 'enter' ? c.default : answers.folder
      const ok = c.validate?.(v) ?? true
      if (ok !== true) throw new Error(`refused: ${ok}`)
      return v
    },
  }
  const screen = { page: (n: number, of: number) => void shown.pages.push(`${n}/${of}`) }
  return { ask, screen, shown }
}

test('five pages with the desktop app, each saying where you are', async () => {
  const f = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter' })
  await runPages(f.ask, f.screen, now)
  assert.deepEqual(f.shown.pages, ['1/5', '2/5', '3/5', '4/5', '5/5'])
  assert.equal(f.shown.select, 'code')
})

test('the first page asks whether to install the desktop app, defaulting to the answer before', async () => {
  const f = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter' })
  await runPages(f.ask, f.screen, { ...now, desktop: false })
  assert.equal(f.shown.desktop, false)
})

test('without the desktop app there is no editor page, and the editor is left as it was', async () => {
  const f = fake({ desktop: false, editor: 'zed', restart: false, folder: 'enter' })
  const picked = await runPages(f.ask, f.screen, now)
  assert.deepEqual(f.shown.pages, ['1/5', '2/4', '3/4', '4/4'])
  assert.equal(f.shown.select, undefined, 'never asked')
  assert.equal(picked.desktop, false)
  assert.equal(picked.editor, 'code')
})

test('the answers come back as picked; Enter on the folder keeps the hub’s default unset', async () => {
  const f = fake({ desktop: true, editor: 'zed', restart: true, folder: 'enter', sandbox: true })
  const picked = await runPages(f.ask, f.screen, now)
  assert.deepEqual(picked, { desktop: true, editor: 'zed', restartStopped: true, folder: '', sandbox: true })
})

test('~ is home, the hub’s default: from a folder set before, it goes back to unset', async () => {
  const f = fake({ desktop: false, editor: 'code', restart: false, folder: '~' })
  assert.equal((await runPages(f.ask, f.screen, { ...now, folder: '~/code' })).folder, '')
})

test('a folder typed is kept, trimmed', async () => {
  const f = fake({ desktop: false, editor: 'code', restart: false, folder: '  ~/code  ' })
  assert.equal((await runPages(f.ask, f.screen, now)).folder, '~/code')
})

test('answers are saved outside the repo, and a broken file reads as none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-answers-'))
  try {
    const file = join(dir, 'dominus', 'install.json')
    assert.deepEqual(loadAnswers(file), { asked: false, desktop: null })
    saveAnswers({ asked: true, desktop: true }, file)
    assert.deepEqual(loadAnswers(file), { asked: true, desktop: true })
    assert.match(readFileSync(file, 'utf8'), /"version": 1/)
    saveAnswers({ asked: true, desktop: false }, file)
    assert.deepEqual(loadAnswers(file), { asked: true, desktop: false })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('answers saved before the desktop question read as not answered it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-answers-'))
  try {
    const file = join(dir, 'install.json')
    writeFileSync(file, '{"version":1,"asked":true,"widget":true}\n')
    assert.deepEqual(loadAnswers(file), { asked: true, desktop: null }, 'an old widget answer is ignored')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
