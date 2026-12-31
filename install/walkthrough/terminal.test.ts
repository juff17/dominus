import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Procs, detectTerminal } from './terminal.ts'

type Tree = Record<number, { exe: string; parent: number }>
const procs = (tree: Tree, client: number | null = null, onPath: string[] = ['konsole', 'kitty']): Procs => ({
  exe: pid => tree[pid]?.exe ?? '',
  parent: pid => tree[pid]?.parent ?? 0,
  tmuxClient: () => client,
  find: cmd => (onPath.includes(cmd) ? `/usr/bin/${cmd}` : ''),
})
const gui = { DISPLAY: ':0' }

test('the terminal is found up the process chain, by its binary name', () => {
  const tree: Tree = { 40: { exe: '/usr/bin/node', parent: 30 }, 30: { exe: '/usr/bin/bash', parent: 20 }, 20: { exe: '/usr/bin/zsh', parent: 10 }, 10: { exe: '/usr/bin/konsole', parent: 1 } }
  assert.equal(detectTerminal(gui, procs(tree), 40), 'konsole')
  assert.equal(detectTerminal(gui, procs(tree, null, []), 40), null, 'one not on PATH can’t be picked by name')
})

test("GNOME Terminal's server and WezTerm's GUI map to the command that opens a window", () => {
  const tree: Tree = { 40: { exe: '/usr/bin/bash', parent: 10 }, 10: { exe: '/usr/libexec/gnome-terminal-server', parent: 1 } }
  assert.equal(detectTerminal(gui, procs(tree, null, ['gnome-terminal']), 40), 'gnome-terminal')
  assert.equal(detectTerminal(gui, procs(tree, null, []), 40), null, 'no gnome-terminal command to run')
  const wez: Tree = { 40: { exe: '/usr/bin/bash', parent: 10 }, 10: { exe: '/usr/bin/wezterm-gui', parent: 1 } }
  assert.equal(detectTerminal(gui, procs(wez, null, ['wezterm']), 40), 'wezterm')
})

test('inside tmux it follows the attached client to the terminal around it', () => {
  const tree: Tree = {
    40: { exe: '/usr/bin/bash', parent: 30 },
    30: { exe: '/usr/bin/zsh', parent: 20 },
    20: { exe: '/usr/bin/tmux', parent: 1 },
    60: { exe: '/usr/bin/tmux', parent: 50 },
    50: { exe: '/usr/bin/zsh', parent: 11 },
    11: { exe: '/usr/bin/konsole', parent: 1 },
  }
  assert.equal(detectTerminal(gui, procs(tree, 60), 40), 'konsole')
  assert.equal(detectTerminal(gui, procs(tree, null), 40), null, 'no client to follow')
})

test('over ssh, or with no graphical session, nothing is found', () => {
  const ssh: Tree = { 40: { exe: '/usr/bin/bash', parent: 30 }, 30: { exe: '/usr/sbin/sshd', parent: 10 }, 10: { exe: '/usr/bin/konsole', parent: 1 } }
  assert.equal(detectTerminal(gui, procs(ssh), 40), null)
  const tree: Tree = { 40: { exe: '/usr/bin/bash', parent: 10 }, 10: { exe: '/usr/bin/kitty', parent: 1 } }
  assert.equal(detectTerminal({}, procs(tree), 40), null)
  assert.equal(detectTerminal({ WAYLAND_DISPLAY: 'wayland-0' }, procs(tree), 40), 'kitty')
})

test('a chain with no known terminal finds nothing', () => {
  const tree: Tree = { 40: { exe: '/usr/bin/bash', parent: 10 }, 10: { exe: '/usr/bin/sakura-ish', parent: 1 } }
  assert.equal(detectTerminal(gui, procs(tree), 40), null)
})
