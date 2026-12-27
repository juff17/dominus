import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { loadAnswers, saveAnswers } from './answers.ts'
import { type Current, type Forges, type Prompts, type TerminalPick, defaultTerminal, forgeSwitches, forgesOf, runPages } from './pages.ts'

const now: Current = {
  coders: ['claude'],
  desktop: true,
  editor: 'code',
  editorCommand: '',
  editors: [{ value: 'code', name: 'VS Code' }],
  terminal: 'ghostty',
  terminalPath: '',
  terminalArgs: '-e',
  hasGhostty: true,
  found: { path: '/usr/bin/konsole', name: 'Konsole' },
  restartStopped: false,
  folder: '',
  forges: 'github',
  sandbox: false,
  jira: { site: '', email: '', kind: 'scoped', isTokenSet: false, fromEnv: [] },
}

const noCheck = async () => ({ ok: false as const, why: 'failed' as const, err: 'not asked' })

type Fake = { coders?: string[]; desktop: boolean; editor: string; command?: string; restart: boolean; folder: string; sandbox?: boolean; terminal?: TerminalPick; path?: string; args?: string; forges?: Forges }
function fake(answers: Fake) {
  const shown: { pages: string[]; desktop?: boolean; select?: unknown; terminal?: unknown; terminals?: string[]; argsDefault?: string; forges?: unknown; forgeChoices?: string[] } = { pages: [] }
  const ask: Prompts = {
    checkbox: async c => (answers.coders ?? c.choices.filter(ch => ch.checked).map(ch => ch.value)) as never,
    select: async c => {
      if (/GitHub or GitLab/.test(c.message)) {
        shown.forges = c.default
        shown.forgeChoices = c.choices.map(ch => ch.name)
        return (answers.forges ?? c.default) as never
      }
      if (/Terminal/.test(c.message)) {
        shown.terminal = c.default
        shown.terminals = c.choices.map(ch => String(ch.value))
        return (answers.terminal ?? c.default) as never
      }
      shown.select = c.default
      return answers.editor as never
    },
    password: async () => '',
    confirm: async c => {
      if (/Jira/.test(c.message)) return false
      if (/desktop app/.test(c.message)) {
        shown.desktop = c.default
        return answers.desktop
      }
      return /sandbox/.test(c.message) ? (answers.sandbox ?? false) : answers.restart
    },
    input: async c => {
      if (/editor's command/.test(c.message)) {
        const ok = c.validate?.(answers.command ?? '') ?? true
        if (ok !== true) throw new Error(`refused: ${ok}`)
        return answers.command ?? ''
      }
      if (/Path to the terminal/.test(c.message)) {
        const ok = c.validate?.(answers.path ?? '') ?? true
        if (ok !== true) throw new Error(`refused: ${ok}`)
        return answers.path ?? ''
      }
      if (/Arguments/.test(c.message)) {
        shown.argsDefault = c.default
        return answers.args ?? c.default
      }
      const v = answers.folder === 'enter' ? c.default : answers.folder
      const ok = c.validate?.(v) ?? true
      if (ok !== true) throw new Error(`refused: ${ok}`)
      return v
    },
  }
  const screen = { page: (n: number, of: number) => void shown.pages.push(`${n}/${of}`) }
  return { ask, screen, shown }
}

test('eight pages with the desktop app, each saying where you are', async () => {
  const f = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter' })
  await runPages(f.ask, f.screen, now, noCheck)
  assert.deepEqual(f.shown.pages, ['1/9', '2/9', '3/9', '4/9', '5/9', '6/9', '7/9', '8/9', '9/9'])
  assert.equal(f.shown.select, 'code')
})

test('the first page asks whether to install the desktop app, defaulting to the answer before', async () => {
  const f = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter' })
  await runPages(f.ask, f.screen, { ...now, desktop: false }, noCheck)
  assert.equal(f.shown.desktop, false)
})

test('without the desktop app there is no editor page, and the editor is left as it was', async () => {
  const f = fake({ desktop: false, editor: 'zed', restart: false, folder: 'enter' })
  const picked = await runPages(f.ask, f.screen, now, noCheck)
  assert.deepEqual(f.shown.pages, ['1/9', '2/9', '3/7', '4/7', '5/7', '6/7', '7/7'])
  assert.equal(f.shown.select, undefined, 'never asked')
  assert.equal(f.shown.terminal, undefined, 'never asked')
  assert.equal(picked.desktop, false)
  assert.equal(picked.editor, 'code')
  assert.equal(picked.terminal, 'ghostty')
})

test('the answers come back as picked; Enter on the folder keeps the hub’s default unset', async () => {
  const f = fake({ desktop: true, editor: 'zed', restart: true, folder: 'enter', sandbox: true })
  const picked = await runPages(f.ask, f.screen, now, noCheck)
  assert.deepEqual(picked, { coders: ['claude'], desktop: true, editor: 'zed', editorCommand: '', terminal: 'ghostty', terminalPath: '', terminalArgs: '-e', restartStopped: true, folder: '', forges: 'github', sandbox: true, jira: null })
})

test('the terminal install runs in is offered by name, and the default is Ghostty only when it is installed', async () => {
  const f = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter', terminal: 'installer' })
  const picked = await runPages(f.ask, f.screen, { ...now, hasGhostty: false }, noCheck)
  assert.deepEqual(f.shown.terminals, ['ghostty', 'installer', 'other'])
  assert.equal(f.shown.terminal, 'installer')
  assert.equal(picked.terminal, 'installer')
  assert.equal(defaultTerminal(now), 'ghostty')
  assert.equal(defaultTerminal({ ...now, terminal: 'other' }), 'other')
})

test('with no terminal detected the option is not offered and the page still completes', async () => {
  const f = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter' })
  const picked = await runPages(f.ask, f.screen, { ...now, hasGhostty: false, found: null, terminal: 'installer' }, noCheck)
  assert.deepEqual(f.shown.terminals, ['ghostty', 'other'])
  assert.equal(picked.terminal, 'ghostty')
})

test('other asks for a path that must be an executable, then its arguments, known ones filled in', async t => {
  const f = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter', terminal: 'other', path: '/bin/sh' })
  const picked = await runPages(f.ask, f.screen, now, noCheck)
  assert.equal(picked.terminalPath, '/bin/sh')
  assert.equal(f.shown.argsDefault, '-e')
  const bin = mkdtempSync(join(tmpdir(), 'pages-'))
  t.after(() => rmSync(bin, { recursive: true, force: true }))
  const gnome = join(bin, 'gnome-terminal')
  writeFileSync(gnome, '#!/bin/sh\n', { mode: 0o755 })
  const known = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter', terminal: 'other', path: gnome })
  await runPages(known.ask, known.screen, now, noCheck)
  assert.equal(known.shown.argsDefault, '--')
  const kitty = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter', terminal: 'other', path: '/nowhere/kitty' })
  await assert.rejects(runPages(kitty.ask, kitty.screen, now, noCheck), /refused: \/nowhere\/kitty doesn’t exist/)
  const relative = fake({ desktop: true, editor: 'code', restart: false, folder: 'enter', terminal: 'other', path: 'kitty' })
  await assert.rejects(runPages(relative.ask, relative.screen, now, noCheck), /refused: A path from/)
})

test('other editor asks for a command whose program can be found', async () => {
  const f = fake({ desktop: true, editor: 'other', command: ' sh -c true ', restart: false, folder: 'enter' })
  assert.equal((await runPages(f.ask, f.screen, now, noCheck)).editorCommand, 'sh -c true')
  const gone = fake({ desktop: true, editor: 'other', command: 'no-such-editor-here', restart: false, folder: 'enter' })
  await assert.rejects(runPages(gone.ask, gone.screen, now, noCheck), /refused: no-such-editor-here isn’t on PATH/)
  const empty = fake({ desktop: true, editor: 'other', command: '', restart: false, folder: 'enter' })
  await assert.rejects(runPages(empty.ask, empty.screen, now, noCheck), /refused: No command is set/)
})

test('~ is home, the hub’s default: from a folder set before, it goes back to unset', async () => {
  const f = fake({ desktop: false, editor: 'code', restart: false, folder: '~' })
  assert.equal((await runPages(f.ask, f.screen, { ...now, folder: '~/code' }, noCheck)).folder, '')
})

test('a folder typed is kept, trimmed', async () => {
  const f = fake({ desktop: false, editor: 'code', restart: false, folder: '  ~/code  ' })
  assert.equal((await runPages(f.ask, f.screen, now, noCheck)).folder, '~/code')
})

test('answers are saved outside the repo, and a broken file reads as none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-answers-'))
  try {
    const file = join(dir, 'dominus', 'install.json')
    assert.deepEqual(loadAnswers(file), { asked: false, desktop: null, coders: [] })
    saveAnswers({ asked: true, desktop: true, coders: ['claude'] }, file)
    assert.deepEqual(loadAnswers(file), { asked: true, desktop: true, coders: ['claude'] })
    assert.match(readFileSync(file, 'utf8'), /"version": 1/)
    saveAnswers({ asked: true, desktop: false, coders: ['antigravity'] }, file)
    assert.deepEqual(loadAnswers(file), { asked: true, desktop: false, coders: ['antigravity'] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('answers saved before the desktop question read as not answered it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'install-answers-'))
  try {
    const file = join(dir, 'install.json')
    writeFileSync(file, '{"version":1,"asked":true,"widget":true}\n')
    assert.deepEqual(loadAnswers(file), { asked: true, desktop: null, coders: [] }, 'an old widget answer is ignored')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GitHub, GitLab or Both, defaulting to what Settings has turned on, and saved back as the two switches', async () => {
  const f = fake({ desktop: false, editor: 'code', restart: false, folder: 'enter', forges: 'both' })
  const picked = await runPages(f.ask, f.screen, { ...now, forges: 'gitlab' }, noCheck)
  assert.deepEqual(f.shown.forgeChoices, ['GitHub', 'GitLab', 'Both'])
  assert.equal(f.shown.forges, 'gitlab')
  assert.equal(picked.forges, 'both')
  assert.equal(forgesOf(true, false), 'github')
  assert.equal(forgesOf(false, true), 'gitlab')
  assert.equal(forgesOf(true, true), 'both')
  assert.equal(forgesOf(false, false), 'github', 'both off reads as GitHub, the default')
  for (const f of ['github', 'gitlab', 'both'] as const) {
    const on = forgeSwitches(f)
    assert.equal(forgesOf(on.github, on.gitlab), f)
  }
})
