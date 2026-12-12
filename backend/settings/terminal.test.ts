import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { onPath, problemWith, splitArgs } from './apps.ts'
import { terminalName, terminalOf } from './terminal.ts'

const TMP = mkdtempSync(join(tmpdir(), 'terminal-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
const BIN = join(TMP, 'bin')
mkdirSync(BIN)
for (const name of ['konsole', 'gnome-terminal', 'kitty', 'wezterm', 'myterm']) writeFileSync(join(BIN, name), '#!/bin/sh\n', { mode: 0o755 })
writeFileSync(join(BIN, 'plain'), 'text\n', { mode: 0o644 })

const base = { 'terminal.app': 'ghostty', 'terminal.installer': '', 'terminal.path': '', 'terminal.args': '-e' } as const

test('a known terminal gets its own way of taking a command, found by its binary name', () => {
  const form = (name: string) => terminalOf({ ...base, 'terminal.app': 'installer', 'terminal.installer': join(BIN, name) })
  assert.deepEqual(form('konsole').args, ['-e'])
  assert.deepEqual(form('gnome-terminal').args, ['--'])
  assert.deepEqual(form('kitty').args, [])
  assert.deepEqual(form('wezterm').args, ['start', '--'])
  assert.deepEqual(form('myterm').args, ['-e'])
  assert.equal(form('gnome-terminal').name, 'GNOME Terminal')
  assert.equal(form('myterm').name, 'myterm')
  assert.equal(form('konsole').problem, null)
})

test('other takes its own arguments, split on spaces', () => {
  const term = terminalOf({ ...base, 'terminal.app': 'other', 'terminal.path': join(BIN, 'kitty'), 'terminal.args': ' --single-instance  -e ' })
  assert.deepEqual(term.args, ['--single-instance', '-e'])
  assert.deepEqual(terminalOf({ ...base, 'terminal.app': 'other', 'terminal.path': join(BIN, 'myterm'), 'terminal.args': '' }).args, [])
  assert.deepEqual(splitArgs('start --'), ['start', '--'])
})

test('Ghostty is found on PATH, and says so when it is not', () => {
  assert.deepEqual(terminalOf(base, () => '/usr/bin/ghostty'), { choice: 'ghostty', name: 'Ghostty', path: '/usr/bin/ghostty', args: ['-e'], problem: null })
  assert.match(terminalOf(base, () => '').problem ?? '', /Ghostty isn't on PATH/)
})

test('a missing, unset or non-executable path is a problem', () => {
  assert.match(terminalOf({ ...base, 'terminal.app': 'installer' }).problem ?? '', /No terminal was found when install ran/)
  assert.match(terminalOf({ ...base, 'terminal.app': 'other' }).problem ?? '', /No path is set/)
  assert.match(terminalOf({ ...base, 'terminal.app': 'other', 'terminal.path': join(BIN, 'gone') }).problem ?? '', /doesn't exist/)
  assert.match(problemWith(join(BIN, 'plain')) ?? '', /isn't executable/)
  assert.match(problemWith(BIN) ?? '', /isn't a program/)
  assert.equal(problemWith(join(BIN, 'konsole')), null)
})

test('onPath finds an executable in PATH order', () => {
  assert.equal(onPath('konsole', `/nowhere:${BIN}`), join(BIN, 'konsole'))
  assert.equal(onPath('plain', BIN), '')
  assert.equal(onPath('ghostty', BIN), '')
  assert.equal(terminalName('/usr/libexec/xterm'), 'xterm')
})
