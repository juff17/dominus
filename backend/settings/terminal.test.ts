import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { type TerminalId, onPath, problemWith, splitArgs } from './apps.ts'
import { terminalName, terminalOf, withoutInstaller } from './terminal.ts'

const TMP = mkdtempSync(join(tmpdir(), 'terminal-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
const BIN = join(TMP, 'bin')
mkdirSync(BIN)
for (const name of ['konsole', 'gnome-terminal', 'kitty', 'wezterm', 'myterm']) writeFileSync(join(BIN, name), '#!/bin/sh\n', { mode: 0o755 })
writeFileSync(join(BIN, 'plain'), 'text\n', { mode: 0o644 })

const base = { 'terminal.app': 'auto', 'terminal.path': '', 'terminal.args': '-e' } as const
const installed = (...ids: string[]) => (cmd: string) => (ids.includes(cmd) ? `/usr/bin/${cmd}` : '')

test('a terminal picked by name runs from PATH, with its own way of taking a command', () => {
  const args = (app: TerminalId) => terminalOf({ ...base, 'terminal.app': app }, installed(app)).args
  assert.deepEqual(args('konsole'), ['-e'])
  assert.deepEqual(args('gnome-terminal'), ['--'])
  assert.deepEqual(args('kitty'), [])
  assert.deepEqual(args('wezterm'), ['start', '--'])
  assert.deepEqual(terminalOf({ ...base, 'terminal.app': 'konsole' }, installed('ghostty', 'konsole')), { choice: 'konsole', name: 'Konsole', path: '/usr/bin/konsole', args: ['-e'], problem: null })
})

test('the first one found is used until you pick, and Ghostty is looked for first, as it was the default before', () => {
  assert.deepEqual(terminalOf(base, installed('konsole', 'ghostty')), { choice: 'auto', name: 'Ghostty', path: '/usr/bin/ghostty', args: ['-e'], problem: null })
  assert.equal(terminalOf(base, installed('xterm', 'kitty')).name, 'kitty')
  assert.match(terminalOf(base, installed()).problem ?? '', /No terminal Dominus knows is on PATH/)
})

test('other takes its own arguments, split on spaces', () => {
  const term = terminalOf({ ...base, 'terminal.app': 'other', 'terminal.path': join(BIN, 'kitty'), 'terminal.args': ' --single-instance  -e ' })
  assert.deepEqual(term.args, ['--single-instance', '-e'])
  assert.equal(term.name, 'kitty')
  const unknown = terminalOf({ ...base, 'terminal.app': 'other', 'terminal.path': join(BIN, 'myterm'), 'terminal.args': '' })
  assert.deepEqual([unknown.name, unknown.args, unknown.problem], ['myterm', [], null])
  assert.deepEqual(splitArgs('start --'), ['start', '--'])
})

test('a missing, unset or non-executable terminal is a problem', () => {
  assert.match(terminalOf({ ...base, 'terminal.app': 'konsole' }, installed('ghostty')).problem ?? '', /Konsole isn’t on PATH/)
  assert.match(terminalOf({ ...base, 'terminal.app': 'other' }).problem ?? '', /No path is set/)
  assert.match(terminalOf({ ...base, 'terminal.app': 'other', 'terminal.path': join(BIN, 'gone') }).problem ?? '', /doesn’t exist/)
  assert.match(problemWith(join(BIN, 'plain')) ?? '', /isn’t executable/)
  assert.match(problemWith(BIN) ?? '', /isn’t a program/)
  assert.equal(problemWith(join(BIN, 'konsole')), null)
})

test('the terminal the installer had found becomes a pick by name, or by path when PATH finds another', () => {
  const saved = { 'terminal.app': 'installer', 'terminal.installer': '/usr/bin/konsole', 'terminal.path': '/opt/old' }
  assert.deepEqual(withoutInstaller(saved, installed('konsole')), { ...saved, 'terminal.app': 'konsole' })
  assert.deepEqual(withoutInstaller({ ...saved, 'terminal.installer': '/opt/wezterm' }, installed('wezterm')), { 'terminal.app': 'other', 'terminal.installer': '/opt/wezterm', 'terminal.path': '/opt/wezterm', 'terminal.args': 'start --' })
  assert.deepEqual(withoutInstaller({ 'terminal.app': 'installer' }), { 'terminal.app': 'auto' })
  assert.deepEqual(withoutInstaller({ 'terminal.app': 'ghostty', 'terminal.installer': '/usr/bin/konsole' }), { 'terminal.app': 'ghostty', 'terminal.installer': '/usr/bin/konsole' })
})

test('onPath finds an executable in PATH order', () => {
  assert.equal(onPath('konsole', `/nowhere:${BIN}`), join(BIN, 'konsole'))
  assert.equal(onPath('plain', BIN), '')
  assert.equal(onPath('ghostty', BIN), '')
  assert.equal(terminalName('/usr/libexec/xterm'), 'xterm')
})
