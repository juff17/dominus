// Contract: the diagram-pane mod (plugins/diagram-pane/) writes its pane files where
// dominusd (backend/services/diagrams.ts) reads them for the desktop app,
// under the same names. The mod runs inside Claude Code and dominusd in Node,
// so each side is read as text: the cache root and its fallback, the folder, and the
// two file names (plugins/diagram-pane/README.md, under Pane files).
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
  root: match(read('plugins', 'diagram-pane', 'hooks', 'mermaid.ts'), /\(await \$\.env\.get\('(\w+)'\)\) \|\| `\$\{await \$\.env\.get\('HOME'\)\}\/([\w.]+)`/, 'the mod’s cache root'),
  dir: match(read('plugins', 'diagram-pane', 'hooks', 'mermaid.ts'), /return `\$\{root\}\/([\w-]+)`/, 'the mod’s cache folder')[0],
  ...(() => {
    const pane = read('plugins', 'diagram-pane', 'hooks', 'pane.tsx')
    const [panes, job] = match(pane, /`\$\{await cacheDir\(\$\)\}\/(\w+)\/(job-\$\{job\}\.json)`/, 'the mod’s job file')
    const [tmux] = match(pane, /`\$\{await cacheDir\(\$\)\}\/panes\/(\$\{socket\}-\$\{pane\.replace\('%', ''\)\}\.json)`/, 'the mod’s tmux file')
    return { panes, job, tmux }
  })(),
}

const READER = (() => {
  const names = read('backend', 'services', 'diagrams.ts')
  const [env, fallback, dir, panes] = match(names, /export const panesDir = .*?=> `\$\{env\.(\w+) \|\| `\$\{homedir\(\)\}\/([\w.]+)`\}\/([\w-]+)\/(\w+)`/, 'dominusd’s panes folder')
  const [tmux] = match(names, /export const paneFile = [^=]+=> `\$\{panes\}\/(\$\{socket\}-\$\{pane\.replace\('%', ''\)\}\.json)`/, 'dominusd’s tmux file')
  const [job] = match(names, /export const jobFile = [^=]+=> `\$\{panes\}\/(job-\$\{job\}\.json)`/, 'dominusd’s job file')
  return { root: [env, fallback], dir, panes, tmux, job }
})()

test('the mod writes pane files in the folder dominusd reads', () => {
  assert.deepEqual(MOD.root, READER.root, 'the cache root and its fallback under HOME')
  assert.equal(MOD.dir, READER.dir)
  assert.equal(MOD.panes, READER.panes)
})

test('the mod and dominusd name a tmux pane’s file and a job’s file alike', () => {
  assert.equal(MOD.tmux, READER.tmux)
  assert.equal(MOD.job, READER.job)
})
