import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const MAIN = join(REPO, 'desktop', 'src', 'main')
const main = readdirSync(MAIN).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).map(f => readFileSync(join(MAIN, f), 'utf8')).join('\n')
const preload = readFileSync(join(REPO, 'desktop', 'src', 'preload.ts'), 'utf8')
const named = (text, re) => [...new Set([...text.matchAll(re)].map(m => m[1]))].sort()
const WHY = 'A channel only one side names does nothing in the app, and no type check sees it. Change desktop/src/preload.ts and desktop/src/main together.'

test('every channel the window calls, sends or listens to is one the main process answers, hears or sends, and none is left over', () => {
  const pairs = {
    'invoke and handle': [named(preload, /ipcRenderer\.invoke\('([\w:]+)'/g), named(main, /ipcMain\.handle\('([\w:]+)'/g)],
    'send and on': [named(preload, /ipcRenderer\.send\('([\w:]+)'/g), named(main, /ipcMain\.on\('([\w:]+)'/g)],
    'on and send': [named(preload, /ipcRenderer\.on\('([\w:]+)'/g), named(main, /(?:\.send|\btell)\((?:[\w.]+, )?'([\w:]+)'/g)],
  }
  for (const [what, [window, process]] of Object.entries(pairs)) {
    assert.ok(window.length > 5, `${what}: found only ${window.length} channels`)
    assert.deepEqual(window, process, `${what}: ${WHY}`)
  }
})
