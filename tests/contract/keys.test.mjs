import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { GHOSTTY } from '../harness.mjs'

const ghostty = readFileSync(join(GHOSTTY, 'config.ghostty'), 'utf8')
const layout = readFileSync(join(GHOSTTY, 'layout.conf'), 'utf8')

const ghosttyBinds = [...ghostty.matchAll(/^keybind = (\S+?)=(\S+)$/gm)].map(m => ({ key: m[1], action: m[2] }))
const userKeys = new Map([...layout.matchAll(/^set -s user-keys\[(\d+)\] "\\e\[(\d+)~"$/gm)].map(m => [Number(m[1]), Number(m[2])]))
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
    assert.match(userBinds.get(i) ?? '', /^run-shell -b 'tmux -L "\$\{GHOSTTY_TABS_SOCKET:-ghostty\}" /)
  }
  assert.match(layout, /^set -g @tab_session "#\{s\/\^layout-\/ghostty-\/:session_name\}"$/m)
  assert.equal(userBinds.get(1), `run-shell -b '"#{@conf}/bin/ghostty-tabs" --close "#{E:@tab_session}"'`)
})

const tmux = readFileSync(join(GHOSTTY, 'tmux.conf'), 'utf8')

test('the tab server has no prefix key, so every key reaches the program in the tab', () => {
  const why = 'tmux’s C-b would swallow the key Claude Code uses to send a task to the background, and C-b d would end the whole window.'
  assert.match(tmux, /^set -g prefix None$/m, why)
  assert.match(tmux, /^set -g prefix2 None$/m, why)
})

test('a closed tab session tells ghostty-surface itself, even though run_tabs does the same', () => {
  assert.match(
    tmux,
    /^set-hook -g session-closed "run-shell -b '\\"#\{@conf\}\/bin\/ghostty-surface\\" closed /m,
    'Keep the session-closed hook even though run_tabs does the same: it ends the window’s layout session whenever its tab session closes, also when run_tabs is not the one left to do it.',
  )
})

test('each tab’s × close range takes in the space on either side, so a click beside the × still closes it', () => {
  for (const option of ['window-status-format', 'window-status-current-format']) {
    const format = tmux.match(new RegExp(`^set -g ${option} "(.*)"$`, 'm'))?.[1] ?? ''
    assert.match(format, /#\[range=user\|close-#\{window_index\}[^\]]*\] × #\[norange/, `${option}: the close range must start before ' × ' and end after it`)
  }
})

test('the status-bar mouse bindings name the tab they act on through run-shell', () => {
  const down = tmux.match(/^bind -n MouseDown1Status if -F "#\{m:close-\*,#\{mouse_status_range\}\}" \{\n(.*)\n\}/m)?.[1] ?? ''
  assert.match(down, /^ {2}run-shell -b '.*ghostty-tabs" --close "#\{session_name\}" "#\{s\/close-\/\/:mouse_status_range\}"'$/, 'MouseDown1Status closes the tab whose number its close range names, passed through run-shell')
  assert.match(
    tmux,
    /^bind -n MouseDrag1Status run-shell "tmux swap-window -d -s '=#\{session_name\}:#\{active_window_index\}' -t '=#\{session_name\}:#\{window_index\}'"$/m,
    'MouseDrag1Status names both windows by number through run-shell, which expands them for the tab under the mouse',
  )
})

test('the Ghostty keys that would act on the whole window go to the program instead', () => {
  for (const key of ['ctrl+shift+w', 'ctrl+shift+a']) assert.equal(ghosttyBinds.find(b => b.key === key)?.action, 'unbind', key)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.equal(ghosttyBinds.find(b => b.key === `alt+${n}`)?.action, 'unbind', `alt+${n}`)
})
