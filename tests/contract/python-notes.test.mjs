// Contract: the notes notify.sh and watch_pr.py write are what the tray's
// readNotes reads, and old ones go.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../harness.mjs'
import { SCRIPTS, nodeJson, needs } from '../fixtures/shell/lib.mjs'
import { AGENT, forgeBox } from '../fixtures/shell/python.mjs'

const skipPythonJq = needs('python3', 'jq')
test('notify.sh’s and watch_pr.py’s notes are what readNotes reads; old ones go', { skip: skipPythonJq }, () => {
  const box = forgeBox('contract-notes')
  try {
    const r = spawnSync(join(SCRIPTS, 'notify.sh'), ['jstack !123', 'A fix is ready to push'], { env: box.env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const t = spawnSync(
      'python3',
      ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(SCRIPTS)}); import watch_pr; watch_pr.tray_note("feat: ci passed", "build ✓")`],
      { env: { ...box.env, CLAUDE_CODE_SESSION_ID: 'claude-9', TMUX_PANE: '' }, encoding: 'utf8' },
    )
    assert.equal(t.status, 0, t.stderr)
    const notes = join(box.runtime, 'agent-hub', 'notes')
    // A day and a bit old, past tray.noteHours (24).
    writeFileSync(join(notes, '0000-old.json'), JSON.stringify({ title: 'old', message: 'gone', at: Date.now() - 25 * 3600 * 1000 }))
    const got = nodeJson(
      box,
      `const t = await import(${JSON.stringify(join(CONF, 'services/inbox/items.ts'))})
const notes = t.readNotes()
const out = t.trayItems([${JSON.stringify(AGENT)}], new Set(), new Set(), notes, [])
console.log(JSON.stringify({ notes, items: out.items.map(({ since, age, ...it }) => it) }))`,
    )
    assert.equal(existsSync(join(notes, '0000-old.json')), false)
    assert.deepEqual(
      got.notes.map(({ at, file, ...n }) => [n, typeof at, /^\d+-\d+$/.test(file)]),
      [
        // tmux: the server the pane is on, unset here, so the tray won't match by pane.
        [{ title: 'jstack !123', message: 'A fix is ready to push', session: 'claude-1', pane: '%7', tmux: '' }, 'number', true],
        [{ title: 'feat: ci passed', message: 'build ✓', session: 'claude-9', pane: '', tmux: '' }, 'number', true],
      ],
    )
    assert.deepEqual(
      got.items.map(it => [it.id.startsWith('n:'), it.section, it.glyph, it.agent, it.title, it.meta, it.actions]),
      [
        // The session that wrote it is an agent the tray knows: Go and Dismiss.
        [true, 'you', '▲', 'claude-1', 'A fix is ready to push', 'jstack !123 · gad · tab 2', ['go', 'dismiss']],
        [true, 'you', '▲', '', 'build ✓', 'feat: ci passed', ['dismiss']],
      ],
    )
    assert.deepEqual(readdirSync(notes).filter(f => !f.endsWith('.json')), [])
  } finally {
    box.cleanup()
  }
})
