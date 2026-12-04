#!/usr/bin/env node
// The rail's ⚙ settings panel, in an overlay (bin/ghostty-settings) sized by
// layout.settingsPercent. Every change is saved as it's made.
//   settings-view.ts [section id]   the section it opens on
//
// This file wires the keys and the terminal; state.ts holds the state and
// what keys do, draw.ts draws it.

import { existsSync } from 'node:fs'

import { onPath } from '../../core/forge.ts'
import { logger } from '../../core/log.ts'
import { envFile, envSet } from '../../settings/env.ts'
import { type PromptId, fileOf, instructions } from '../../settings/prompts.ts'
import { openOverlay } from '../../tui/overlay.ts'
import { tokens } from '../../tui/term.ts'
import { logCrashes } from '../logging.ts'
import { type Shown, frame } from './draw.ts'
import { askLogins, effects, follow, mayClose, onKey, start, typeText, values } from './state.ts'

logCrashes(logger('settings-panel'))

const s = start(process.argv[2])

const ov = openOverlay({
  name: 'settings-panel',
  key: 'keys.settings',
  box: () => {
    const share = `${values()['layout.settingsPercent']}%` as const
    return { w: share, h: share }
  },
})

// Read for each draw: the file may have changed since, here or elsewhere.
const promptLines = (id: PromptId): number | null =>
  existsSync(fileOf(id)) ? instructions(id).split('\n').filter(l => l.trim()).length : null
const shown = (): Shown => ({ values: values(), promptLines, envSet: envSet(), envFile: envFile(), onPath: cli => onPath(cli) })

function draw() {
  // A resize draws with no key first, and the file may have changed since.
  follow(s)
  askLogins(values(), draw)
  const f = frame(s, ov.size(), shown())
  s.scroll = f.scroll
  ov.paint(f.lines, f.title)
}

// A change dominusd has answered, or refused, shows as it comes.
effects.changed = draw

ov.start(data => {
  for (const tok of tokens(data)) {
    if (tok.paste !== undefined) typeText(s, tok.paste)
    else if (tok.mouse) {
      if (ov.mouse(tok.mouse) === 'close') ov.quit()
    } else if (tok.key && ((mayClose(s) && ov.closes(tok.key)) || onKey(s, tok.key) === 'quit')) ov.quit()
  }
  draw()
}, draw)
