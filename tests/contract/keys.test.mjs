// Contract: the Ghostty workspace's tab keys. Ghostty turns them into
// csi:900N~, and layout.conf binds each as a user-key that acts on the
// window's tab session.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { GHOSTTY } from '../harness.mjs'

const ghostty = readFileSync(join(GHOSTTY, 'config.ghostty'), 'utf8')
const layout = readFileSync(join(GHOSTTY, 'layout.conf'), 'utf8')

// config.ghostty's keybind = <key>=<action>, in file order.
const ghosttyBinds = [...ghostty.matchAll(/^keybind = (\S+?)=(\S+)$/gm)].map(m => ({ key: m[1], action: m[2] }))
const userKeys = new Map([...layout.matchAll(/^set -s user-keys\[(\d+)\] "\\e\[(\d+)~"$/gm)].map(m => [Number(m[1]), Number(m[2])]))
// layout.conf's `bind -n UserN …` lines, N → the command.
const userBinds = new Map([...layout.matchAll(/^bind -n User(\d+) (.*)$/gm)].map(m => [Number(m[1]), m[2]]))

test('every csi:900N~ Ghostty sends is a layout.conf user-key, and every user-key is bound', () => {
  const csi = ghosttyBinds.filter(b => b.action.startsWith('csi:'))
  assert.deepEqual(
    csi.map(b => `${b.key}=${b.action}`),
    [
      'ctrl+shift+t=csi:9001~',
      'ctrl+shift+x=csi:9002~',
      'ctrl+tab=csi:9003~',
      'ctrl+shift+tab=csi:9004~',
      'ctrl+shift+arrow_right=csi:9003~',
      'ctrl+shift+arrow_left=csi:9004~',
      'ctrl+shift+page_up=csi:9005~',
      'ctrl+shift+page_down=csi:9006~',
    ],
  )
  // user-keys[i] is \e[900(i+1)~.
  assert.deepEqual([...userKeys], [0, 1, 2, 3, 4, 5].map(i => [i, 9001 + i]))
  assert.deepEqual([...userBinds.keys()], [...userKeys.keys()])
})

test('each Ghostty tab key does in tmux what its name says, on the window’s tab session', () => {
  const does = {
    9001: /new-window/,
    9003: /next-window/,
    9004: /previous-window/,
    9005: /swap-window .*:-1"'$/,
    9006: /swap-window .*:\+1"'$/,
  }
  for (const [code, want] of Object.entries(does)) {
    const i = Number(code) - 9001
    assert.match(userBinds.get(i) ?? '', want, `User${i}`)
    // The tab server as bin/lib/workspace.sh names it: a test's $GHOSTTY_TABS_SOCKET moves it.
    assert.match(userBinds.get(i) ?? '', /^run-shell -b 'tmux -L "\$\{GHOSTTY_TABS_SOCKET:-ghostty\}" /)
  }
  assert.match(layout, /^set -g @tab_session "#\{s\/\^layout-\/ghostty-\/:session_name\}"$/m)
  // Close goes through ghostty-tabs --close (close_tab in bin/lib/workspace.sh).
  assert.equal(userBinds.get(1), `run-shell -b '"#{@conf}/bin/ghostty-tabs" --close "#{E:@tab_session}"'`)
})

test('the Ghostty keys that would act on the whole window go to the program instead', () => {
  for (const key of ['ctrl+shift+w', 'ctrl+shift+a']) assert.equal(ghosttyBinds.find(b => b.key === key)?.action, 'unbind', key)
  // Ghostty's own Alt+digit tab keys too: the tabs are tmux's.
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.equal(ghosttyBinds.find(b => b.key === `alt+${n}`)?.action, 'unbind', `alt+${n}`)
})
