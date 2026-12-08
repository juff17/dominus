// Bundles the desktop app into dist/: the main process (which takes the
// hub's logger and file contract from backend/core, so it logs and finds
// dominusd's socket as every other part does), the preload, and the
// renderer with its HTML, CSS and xterm's CSS, and the renderer's highlighter
// worker.

import { copyFileSync, mkdirSync } from 'node:fs'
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
    // highlight.js's colour schemes, as text to scope (codethemes.ts).
    loader: { '.css': 'text' },
  }),
  // The Changes tab's highlighter, run as the page's Web Worker.
  build({ ...common, entryPoints: [join(HERE, 'src/renderer/highlight.worker.ts')], outfile: join(OUT, 'highlight.worker.js'), platform: 'browser', format: 'iife' }),
])
for (const f of ['index.html', 'app.css', 'theme.css']) copyFileSync(join(HERE, 'src/renderer', f), join(OUT, f))
copyFileSync(join(HERE, 'node_modules/@xterm/xterm/css/xterm.css'), join(OUT, 'xterm.css'))
copyFileSync(join(HERE, 'src/main/ptybridge.py'), join(OUT, 'ptybridge.py'))
