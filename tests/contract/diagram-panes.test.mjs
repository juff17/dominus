// Contract: the diagram-pane mod (diagram-plugin/) writes its pane files where
// the viewer's Diagrams mode (ghostty/viewer/diagrams/) reads them, under the
// same names. The mod runs inside Claude Code and the viewer in Node, so each
// side is read as text: the cache root and its fallback, the folder, and the
// two file names (diagram-plugin/README.md, under Pane files).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const read = (...parts) => readFileSync(join(REPO, ...parts), 'utf8')
const match = (text, re, what) => {
  const m = re.exec(text)
  assert.ok(m, `${what} not found by ${re}`)
  return m.slice(1)
}

const MOD = {
  // cacheDir: (await $.env.get('XDG_CACHE_HOME')) || `${await $.env.get('HOME')}/.cache`, then /claude-diagram-pane
  root: match(read('diagram-plugin', 'hooks', 'mermaid.ts'), /\(await \$\.env\.get\('(\w+)'\)\) \|\| `\$\{await \$\.env\.get\('HOME'\)\}\/([\w.]+)`/, 'the mod’s cache root'),
  dir: match(read('diagram-plugin', 'hooks', 'mermaid.ts'), /return `\$\{root\}\/([\w-]+)`/, 'the mod’s cache folder')[0],
  ...(() => {
    const pane = read('diagram-plugin', 'hooks', 'pane.tsx')
    const [panes, job] = match(pane, /`\$\{await cacheDir\(\$\)\}\/(\w+)\/(job-\$\{job\}\.json)`/, 'the mod’s job file')
    const [tmux] = match(pane, /`\$\{await cacheDir\(\$\)\}\/panes\/(\$\{socket\}-\$\{pane\.replace\('%', ''\)\}\.json)`/, 'the mod’s tmux file')
    return { panes, job, tmux }
  })(),
}

const VIEWER = (() => {
  const state = read('ghostty', 'viewer', 'diagrams', 'state.ts')
  const [env, fallback, dir, panes] = match(state, /panes: `\$\{env\.(\w+) \|\| `\$\{homedir\(\)\}\/([\w.]+)`\}\/([\w-]+)\/(\w+)`/, 'the viewer’s panes folder')
  const names = read('ghostty', 'viewer', 'diagrams', 'diagram.ts')
  const [tmux] = match(names, /export const paneFile = [^=]+=> `\$\{panes\}\/(\$\{socket\}-\$\{pane\.replace\('%', ''\)\}\.json)`/, 'the viewer’s tmux file')
  const [job] = match(names, /export const jobFile = [^=]+=> `\$\{panes\}\/(job-\$\{job\}\.json)`/, 'the viewer’s job file')
  return { root: [env, fallback], dir, panes, tmux, job }
})()

test('the mod writes pane files in the folder the viewer reads', () => {
  assert.deepEqual(MOD.root, VIEWER.root, 'the cache root and its fallback under HOME')
  assert.equal(MOD.dir, VIEWER.dir)
  assert.equal(MOD.panes, VIEWER.panes)
})

test('the mod and the viewer name a tmux pane’s file and a job’s file alike', () => {
  assert.equal(MOD.tmux, VIEWER.tmux)
  assert.equal(MOD.job, VIEWER.job)
})
