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
  const names = read('backend', 'services', 'workspace', 'diagrams', 'diagrams.ts')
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

test('dominusd knows the files the mod leaves when a session ends', () => {
  const [ended] = match(read('plugins', 'diagram-pane', 'hooks', 'pane.tsx'), /const endedFile = [^=]+=> `\$\{panes\}\/(ended-)\$\{name\}\.json`/, 'the mod’s ended file')
  assert.match(read('backend', 'services', 'workspace', 'diagrams', 'diagrams.ts'), new RegExp(`isEndedFile = .*\\^${ended}`))
})

test('the mod and dominusd name a tmux pane’s file and a job’s file alike', () => {
  assert.equal(MOD.tmux, READER.tmux)
  assert.equal(MOD.job, READER.job)
})

test('kept diagrams live in the state folder, because the cache may be cleared', () => {
  const why = 'Kept diagrams live in the state folder because ~/.cache may be cleared. Keep contract.json’s diagrams file under state and open the store at file(\'diagrams\').'
  for (const at of [['backend', 'core', 'contract.json'], ['plugins', 'dominus', 'lib', 'contract.json']]) {
    const { files } = JSON.parse(read(...at))
    assert.equal(files.diagrams?.dir, 'state', `${at.join('/')}: ${why}`)
  }
  assert.match(read('backend', 'services', 'workspace', 'diagrams', 'routes.ts'), /diagramStore\(\{ dir: file\('diagrams'\)/, why)
})
