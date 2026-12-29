import { copyFileSync, cpSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const HERE = import.meta.dirname
const OUT = join(HERE, 'dist')
mkdirSync(OUT, { recursive: true })

const common = { bundle: true, sourcemap: 'linked', logLevel: 'warning', target: 'es2023' }
await Promise.all([
  build({ ...common, entryPoints: [join(HERE, 'src/main/main.ts')], outfile: join(OUT, 'main.js'), platform: 'node', format: 'esm', external: ['electron'] }),
  build({ ...common, entryPoints: [join(HERE, 'src/preload.ts')], outfile: join(OUT, 'preload.cjs'), platform: 'node', format: 'cjs', external: ['electron'] }),
  build({
    ...common,
    entryPoints: [join(HERE, 'src/renderer/main.tsx')],
    outfile: join(OUT, 'renderer.js'),
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    loader: { '.css': 'text', '.woff2': 'dataurl' },
  }),
  build({ ...common, entryPoints: [join(HERE, 'src/renderer/styles/index.css')], outfile: join(OUT, 'app.css'), loader: { '.woff2': 'file' }, assetNames: 'fonts/[name]', external: ['*.woff'] }),
  build({ ...common, entryPoints: [join(HERE, 'src/renderer/highlight.worker.ts')], outfile: join(OUT, 'highlight.worker.js'), platform: 'browser', format: 'iife' }),
  build({ ...common, entryPoints: [join(HERE, 'src/renderer/dictation/mic.worklet.ts')], outfile: join(OUT, 'mic.worklet.js'), platform: 'browser', format: 'iife' }),
])
for (const font of ['noto-sans', 'jetbrains-mono']) copyFileSync(join(HERE, `node_modules/@fontsource/${font}/LICENSE`), join(OUT, `fonts/${font}-LICENSE.txt`))
copyFileSync(join(HERE, 'src/renderer/index.html'), join(OUT, 'index.html'))
copyFileSync(join(HERE, 'node_modules/@xterm/xterm/css/xterm.css'), join(OUT, 'xterm.css'))
const MERMAID = join(HERE, 'node_modules/mermaid/dist')
for (const part of ['mermaid.esm.min.mjs', 'chunks/mermaid.esm.min']) cpSync(join(MERMAID, part), join(OUT, 'mermaid', part), { recursive: true, filter: from => !from.endsWith('.map') })
copyFileSync(join(HERE, 'src/main/ptybridge.py'), join(OUT, 'ptybridge.py'))
