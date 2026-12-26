import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIST } from '../paths.mjs'
import { deflateSync, crc32 } from 'node:zlib'
import { iconPixels, iconSvg } from '../../src/gear.ts'
import { P } from '../../../backend/core/palette.ts'

const { bgra, size } = iconPixels({ gear: P.patina, tile: P.mantle })
const rows = Buffer.alloc(size * (size * 4 + 1))
for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
  const from = (y * size + x) * 4
  rows.set([bgra[from + 2], bgra[from + 1], bgra[from], bgra[from + 3]], y * (size * 4 + 1) + 1 + x * 4)
}
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
const head = Buffer.alloc(13)
head.writeUInt32BE(size, 0)
head.writeUInt32BE(size, 4)
head.set([8, 6, 0, 0, 0], 8)
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
const tray = `data:image/png;base64,${png.toString('base64')}`
const app = `data:image/svg+xml;base64,${Buffer.from(iconSvg({ gear: P.patina, tile: P.mantle, edge: P.surface0 })).toString('base64')}`

const img = (src, px, extra = '') => `<img alt="" src="${src}" style="display: block; width: ${px}px; height: ${px}px; ${extra}">`
const floating = 'border: 1px solid #4a4d57; border-radius: 6px; background: #2b2d35; box-shadow: 0 8px 24px rgba(0, 0, 0, .45); color: #eceef4; font-size: 13px; line-height: 18px'
const item = text => `<div style="padding: 6px 14px; white-space: nowrap">${text}</div>`
const menu = `<div style="position: absolute; right: 32px; bottom: 54px; padding: 5px 0; ${floating}">${item('Open Dominus')}<div style="height: 1px; margin: 5px 0; background: #4a4d57"></div>${item('Quit Dominus')}</div>`
const tip = `<div style="position: absolute; right: 24px; bottom: 54px; padding: 6px 10px; ${floating}">Dominus</div>`
const panel = (icon, isOn) => `<div style="position: absolute; left: 0; right: 0; bottom: 0; height: 44px; display: flex; align-items: center; justify-content: flex-end; padding: 0 32px; background: #1e1f26; border-top: 1px solid #3a3d47">${icon ? `<span style="padding: 5px; border-radius: 6px; background: ${isOn ? '#3a3d47' : 'transparent'}">${img(tray, 22)}</span>` : ''}</div>`
const desk = inside => `<div style="position: absolute; left: 0; top: 0; width: 640px; height: 360px; overflow: hidden; background: #3c4150">${inside}</div>`
const plain = inside => `<div style="position: absolute; left: 0; top: 0; width: 320px; height: 320px; display: flex; align-items: center; justify-content: center; background: #3c4150">${inside}</div>`
const scenes = {
  icon: desk(panel(true)),
  tip: desk(panel(true, true) + tip),
  menu: desk(panel(true, true) + menu),
  none: desk(panel(false)),
  large: plain(img(tray, size * 4, 'image-rendering: pixelated')),
  app: plain(img(app, 256)),
}
writeFileSync(join(DIST, 'tray-gallery.html'), `<!doctype html>
<html lang="en" data-code="dominus">
<head>
<meta charset="utf-8">
<title>Tray</title>
<link rel="stylesheet" href="theme.css">
<link rel="stylesheet" href="app.css">
</head>
<body>
<div id="scene" style="display: contents"></div>
<script>
const scenes = ${JSON.stringify(scenes)}
document.getElementById('scene').innerHTML = scenes[location.hash.slice(1)]
</script>
</body>
</html>
`)
