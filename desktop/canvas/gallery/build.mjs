import { copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boardCss } from '../css.mjs'
import { DESKTOP, DIST, fromDesktop } from '../paths.mjs'

const { build } = fromDesktop('esbuild')
await build({
  entryPoints: [join(import.meta.dirname, 'gallery.tsx')],
  outfile: join(DIST, 'gallery.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2023',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  loader: { '.css': 'text' },
  nodePaths: [join(DESKTOP, 'node_modules')],
  logLevel: 'warning',
})
writeFileSync(join(DIST, 'gallery.css'), boardCss())
writeFileSync(
  join(DIST, 'gallery.html'),
  `<!doctype html>
<html lang="en" data-code="dominus">
<head>
<meta charset="utf-8">
<title>Gallery</title>
<link rel="stylesheet" href="gallery.css">
<style>:root{--ds-vw:1vw;--ds-vh:1vh}body{overflow:auto;background:var(--panel);color:var(--fg);font:13px/18px var(--font-ui)}</style>
</head>
<body>
<div id="app" style="height: auto; align-items: flex-start"></div>
<script type="module" src="gallery.js"></script>
</body>
</html>
`,
)
for (const file of ['install-gallery.html', 'install-gallery.js']) copyFileSync(join(import.meta.dirname, file), join(DIST, file))
