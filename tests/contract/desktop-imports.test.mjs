import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { REPO, failure } from '../harness.mjs'

const MAIN_MAY = ['core', 'settings', 'release']
const NEVER = ['daemon', 'mcp', 'bin']
const SHAPES = 'backend/daemon/api.ts'
const RENDERER = 'desktop/src/renderer/'
const PRELOAD = 'desktop/src/preload.ts'

const FIX_BACKEND = `The app talks to dominusd over its API (desktop/src/main/api.ts). Electron's side may share ${MAIN_MAY.join(', ')}, and pages may also share types and small pure modules of agents and services. Move what both need down there. The types of dominusd’s own endpoints, in ${SHAPES}, are fine in a page with import type.`
const FIX_PAGE = "A page runs in the browser, where Node and Electron don't exist. For a type, write import type { … }, because import { type … } still loads the module. For a value, split the pure part into its own file and import that, as backend/clients/forge/tally.ts does, and backend/services/chat/kinds.ts for a file that needs zod. For work only the main process can do, call it through desktop/src/preload.ts."
const FIX_MAIN = "The main process and the preload import nothing from the renderer, not even types. Move what both need to desktop/src/main, in a file that needs no Node or Electron, as desktop/src/main/popaddress.ts is, and import it from there on both sides."

const STATIC = /(?:^|[\n;])\s*(?:import|export)\s*(type\b(?!\s*(?:,|from\b))\s*)?(?:(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*(?:\s*as\s+[\w$]+)?)?\s*from\s*)?['"]([^'"]+)['"]/g
const DYNAMIC = /(?<!\btypeof\s+)\b(?:import|require)\s*\(\s*['"`]([^'"`]+)['"`]\s*\)(?!\s*\.\s*(?!(?:then|catch|finally)\b)\w)/g
const CODE = /\.[mc]?[jt]sx?$/

function importsOf(path) {
  const text = readFileSync(path, 'utf8')
  return [...[...text.matchAll(STATIC)].map(m => ({ to: m[2], isType: !!m[1] })), ...[...text.matchAll(DYNAMIC)].map(m => ({ to: m[1], isType: false }))]
}

const appFiles = root =>
  readdirSync(join(root, 'desktop/src'), { recursive: true, encoding: 'utf8' })
    .filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .map(f => `desktop/src/${f}`)

const isPage = f => f.startsWith(RENDERER) || f === PRELOAD
const targetOf = (root, file, to) => (to.startsWith('.') ? relative(root, resolve(root, dirname(file), to)) : '')
const isFile = path => existsSync(path) && statSync(path).isFile()
const sourceOf = (root, path) => [path, `${path}.ts`, `${path}.tsx`, path.replace(/js(x?)$/, 'ts$1'), path.replace(/js$/, 'tsx'), `${path}/index.ts`, `${path}/index.tsx`].find(p => isFile(join(root, p)))

function pagesReachingNode(root) {
  const bad = []
  for (const page of appFiles(root).filter(isPage)) {
    const seen = new Set()
    const walk = (file, trail) => {
      for (const { to, isType } of importsOf(join(root, file))) {
        if (isType) continue
        if (isBuiltin(to) || (/^electron(\/|$)/.test(to) && !(page === PRELOAD && file === PRELOAD))) bad.push(`${trail.join(' → ')} needs ${to}`)
        if (!to.startsWith('.')) {
          if (!isBuiltin(to) && file.startsWith('backend/')) bad.push(`${trail.join(' → ')} brings ${to} into the window`)
          continue
        }
        const next = sourceOf(root, targetOf(root, file, to))
        if (!next) bad.push(`${trail.join(' → ')} imports ${to}, and no such file was found`)
        if (!next || !CODE.test(next) || next.startsWith(RENDERER) || seen.has(next)) continue
        seen.add(next)
        walk(next, [...trail, next])
      }
    }
    walk(page, [page])
  }
  return bad
}

const importsOfRenderer = root =>
  appFiles(root)
    .filter(f => !f.startsWith(RENDERER))
    .flatMap(f => importsOf(join(root, f)).map(i => targetOf(root, f, i.to)).filter(to => `${to}/`.startsWith(RENDERER)).map(to => `${f} imports ${to}`))

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'desktop-imports-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

test('the app is found', () => {
  const files = appFiles(REPO)
  assert.ok(files.length > 50, `found only ${files.length}`)
  assert.ok(files.includes(PRELOAD))
})

test('the desktop app uses no module of dominusd, the MCP server or the commands', () => {
  const bad = appFiles(REPO).flatMap(f =>
    importsOf(join(REPO, f))
      .filter(i => !(i.isType && isPage(f) && targetOf(REPO, f, i.to) === SHAPES))
      .map(i => targetOf(REPO, f, i.to))
      .filter(to => to.startsWith('backend/') && (NEVER.includes(to.split('/')[1]) || (!isPage(f) && !MAIN_MAY.includes(to.split('/')[1]))))
      .map(to => `${f} imports ${to}`),
  )
  assert.deepEqual(bad, [], failure(FIX_BACKEND, bad))
})

test('a page only runs modules that need no Node, Electron or library of the backend', () => {
  const bad = pagesReachingNode(REPO)
  assert.deepEqual(bad, [], failure(FIX_PAGE, bad))
})

test('the main process imports nothing from the renderer', () => {
  const bad = importsOfRenderer(REPO)
  assert.deepEqual(bad, [], failure(FIX_MAIN, bad))
})

const SHARED = {
  'backend/core/disk.ts': "import { readFileSync } from 'node:fs'\nexport type Disk = string\nexport const read = () => readFileSync('x')\n",
  'backend/core/bare.ts': "import fs, { existsSync } from 'fs/promises'\n",
  'backend/core/deep.ts': "export { read } from './disk.ts'\n",
  'backend/core/checked.ts': "import * as z from 'zod'\nexport const State = { On: 'on' }\nexport const Row = z.object({})\n",
  'backend/core/pure.ts': "import type { Disk } from './disk.ts'\nexport const twice = (d: Disk) => d + d\n",
  'theme/load.mjs': "import { readFileSync } from 'node:fs'\n",
  'desktop/src/preload.ts': "import { contextBridge } from 'electron'\nexport const CHANNEL = 'api'\n",
  'desktop/src/main/window.ts': "import {\n  BrowserWindow,\n} from 'electron'\nexport const make = () => new BrowserWindow()\n",
}

test('a page that reaches Node or Electron is caught however it imports it', t => {
  const caught = {
    "import { read } from '../../../backend/core/disk.ts'": 'backend/core/disk.ts needs node:fs',
    "import { read } from '../../../backend/core/disk'": 'backend/core/disk.ts needs node:fs',
    "import { type Disk } from '../../../backend/core/disk.ts'": 'backend/core/disk.ts needs node:fs',
    "import { State } from '../../../backend/core/checked.ts'": 'backend/core/checked.ts brings zod into the window',
    "import '../../../backend/core/bare.ts'": 'backend/core/bare.ts needs fs/promises',
    "import { read } from '../../../backend/core/deep.ts'": 'backend/core/deep.ts → backend/core/disk.ts needs node:fs',
    "export * from '../../../backend/core/disk.ts'": 'backend/core/disk.ts needs node:fs',
    "const late = await import('../../../backend/core/disk.ts')": 'backend/core/disk.ts needs node:fs',
    "import { make } from '../main/window.ts'": 'desktop/src/main/window.ts needs electron',
    "import { ipcRenderer } from 'electron'": 'needs electron',
    "import { join } from 'path'": 'needs path',
    "import { CHANNEL } from '../preload.ts'": 'desktop/src/preload.ts needs electron',
    "import { make } from '../main/window.js'": 'desktop/src/main/window.ts needs electron',
    "import { load } from '../../../theme/load.mjs'": 'theme/load.mjs needs node:fs',
    "import { gone } from '../main/gone.ts'": 'imports ../main/gone.ts, and no such file was found',
    "type Local = string\nexport type { Local }\nimport { read } from '../../../backend/core/disk.ts'": 'backend/core/disk.ts needs node:fs',
    "import('../../../backend/core/disk.ts').then(m => m.read())": 'backend/core/disk.ts needs node:fs',
  }
  for (const [line, why] of Object.entries(caught)) {
    const root = tree(t, { ...SHARED, 'desktop/src/renderer/page.tsx': `import { h } from 'preact'\n${line}\n` })
    const bad = pagesReachingNode(root)
    assert.equal(bad.length, 1, line)
    assert.ok(bad[0].startsWith('desktop/src/renderer/page.tsx ') && bad[0].endsWith(why), `${line}\n${bad[0]}`)
  }
})

test('a page may import types from anywhere, and values from modules that need no Node', t => {
  const root = tree(t, {
    ...SHARED,
    'desktop/src/renderer/page.tsx': "import { h } from 'preact'\nimport type { Disk } from '../../../backend/core/disk.ts'\nimport type {\n  make,\n} from '../main/window.ts'\nexport type { Disk as D } from '../../../backend/core/disk.ts'\nimport { twice } from '../../../backend/core/pure.ts'\nimport css from './page.css'\nconst local = 1\nexport { local }\nimport type { read } from '../../../backend/core/disk.ts'\ntype Late = import('../../../backend/core/disk.ts').Disk\ntype All = typeof import('../../../backend/core/disk.ts')\n",
    'desktop/src/renderer/page.css': '',
  })
  assert.deepEqual(pagesReachingNode(root), [])
})

test('an import from the renderer is caught in the main process and the preload, types too', t => {
  const root = tree(t, {
    'desktop/src/renderer/look.ts': 'export type Look = string\n',
    'desktop/src/renderer/page.ts': "import { look } from './look.ts'\nimport { pop } from '../main/pop.ts'\n",
    'desktop/src/main/pop.ts': "import { join } from 'node:path'\n",
    'desktop/src/main/main.ts': "import { look } from '../renderer/look.ts'\n",
    'desktop/src/main/late.ts': "const { look } = await import('../renderer/look')\n",
    'desktop/src/preload.ts': "import type { Look } from './renderer/look.ts'\n",
  })
  assert.deepEqual(importsOfRenderer(root).sort(), ['desktop/src/main/late.ts imports desktop/src/renderer/look', 'desktop/src/main/main.ts imports desktop/src/renderer/look.ts', 'desktop/src/preload.ts imports desktop/src/renderer/look.ts'])
})
