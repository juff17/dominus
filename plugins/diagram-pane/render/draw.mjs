import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, session } from 'electron'

const HERE = dirname(fileURLToPath(import.meta.url))
const SELF = realpathSync(fileURLToPath(import.meta.url))
const MERMAID = join(HERE, '..', 'node_modules', 'mermaid', 'dist', 'mermaid.min.js')
const MAX_SIDE = 2048
const MAX_SCALE = 4
const MAX_PROBLEMS = 12
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"

const args = process.argv.slice(process.argv.findIndex(a => existsSync(a) && realpathSync(a) === SELF) + 1)
const [kind, input, output, configFile] = args

const fail = message => {
  process.stderr.write(`Error: ${message}\n`)
  process.exit(1)
}

const crash = error => fail(error instanceof Error ? error.message : String(error))
process.on('uncaughtException', crash)
process.on('unhandledRejection', crash)
setTimeout(() => fail('drawing took over 45 seconds'), 45_000).unref()

function checkSvg(text) {
  const svg = text.trim()
  if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(svg)) return { error: 'the source must be one <svg> element' }
  if (/<script|<foreignObject|\son\w+\s*=/i.test(svg)) return { error: 'no <script>, <foreignObject> or on* handlers: draw with shapes and text only' }
  if (/(?:href|src)\s*=\s*["'](?:https?:|file:|\/\/)/i.test(svg)) return { error: 'no outside links or images: everything must be inside the SVG' }
  const viewBox = svg.match(/viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/)
  if (!viewBox) return { error: 'the <svg> needs a viewBox="0 0 W H"' }
  const [w, h] = [Number(viewBox[3]), Number(viewBox[4])]
  if (!(w > 0 && h > 0)) return { error: 'the viewBox needs a width and height above 0' }
  return { svg, w, h, ox: Number(viewBox[1]), oy: Number(viewBox[2]) }
}

const scaleFor = (w, h) => Math.min(MAX_SCALE, MAX_SIDE / Math.max(w, h))

if (kind !== 'mermaid' && kind !== 'svg') fail('usage: electron draw.mjs mermaid|svg <input> <output> [config.json]')
const source = readFileSync(input, 'utf8')
const checked = kind === 'svg' ? checkSvg(source) : undefined
if (checked?.error) fail(checked.error)

app.disableHardwareAcceleration()
app.setPath('userData', join(dirname(resolve(output)), 'electron'))
app.on('window-all-closed', () => {})

const page = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><style>html,body{margin:0;background:transparent;overflow:hidden}</style></head><body></body></html>`

async function draw() {
  await app.whenReady()
  const ses = session.fromPartition('diagram-pane-draw')
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(data|about|devtools):/.test(details.url) }))
  const start = checked ? { width: Math.ceil(checked.w), height: Math.ceil(checked.h) } : { width: 1600, height: 1200 }
  const win = new BrowserWindow({
    ...start,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: { partition: 'diagram-pane-draw', offscreen: true, sandbox: true, contextIsolation: true, spellcheck: false },
  })
  win.webContents.setFrameRate(10)
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`)
  const js = (fn, arg) => win.webContents.executeJavaScript(`(${fn})(${JSON.stringify(arg)})`)

  let box
  if (kind === 'mermaid') {
    await win.webContents.executeJavaScript(`${readFileSync(MERMAID, 'utf8')}\n;0`)
    const config = configFile ? JSON.parse(readFileSync(configFile, 'utf8')) : {}
    box = await js(drawMermaid, { source, config })
  } else {
    box = await js(placeSvg, checked)
  }
  if (box.error) throw new Error(box.error)
  const problems = kind === 'svg' ? (await js(measure, { w: checked.w, h: checked.h, ox: checked.ox, oy: checked.oy })).slice(0, MAX_PROBLEMS) : []

  const scale = scaleFor(box.w, box.h)
  const size = { width: Math.round(box.w * scale), height: Math.round(box.h * scale) }
  win.setContentSize(size.width, size.height)
  win.webContents.setZoomFactor(scale)
  await js(settle, null)
  await new Promise(done => setTimeout(done, 150))
  const image = await win.webContents.capturePage({ x: 0, y: 0, ...size })
  if (image.isEmpty()) throw new Error('the window drew nothing')
  writeFileSync(output, image.toPNG())
  const drawn = image.getSize()
  process.stdout.write(`${JSON.stringify({ width: drawn.width, height: drawn.height, problems })}\n`)
  app.exit(0)
}

draw().catch(error => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
  app.exit(1)
})

async function drawMermaid({ source, config }) {
  try {
    window.mermaid.initialize({ ...config, startOnLoad: false, securityLevel: 'strict' })
    const { svg } = await window.mermaid.render('diagram', source)
    document.body.innerHTML = svg
  } catch (error) {
    return { error: String(error?.message ?? error) }
  }
  const root = document.querySelector('svg')
  const view = root.viewBox.baseVal
  const w = view?.width || root.getBoundingClientRect().width
  const h = view?.height || root.getBoundingClientRect().height
  root.removeAttribute('style')
  root.setAttribute('width', String(w))
  root.setAttribute('height', String(h))
  root.style.display = 'block'
  await document.fonts.ready
  return { w, h }
}

async function placeSvg({ svg, w, h }) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const parseError = doc.querySelector('parsererror')?.textContent ?? ''
  if (parseError) return { error: `the SVG doesn't parse: ${parseError.split('\n').slice(0, 2).join(' ')}` }
  document.body.innerHTML = svg.replace(/<svg(\s|>)/, `<svg style="display:block;width:${w}px;height:${h}px"$1`)
  await document.fonts.ready
  return { w, h }
}

function settle() {
  return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
}

function measure({ w, h, ox, oy }) {
  const root = document.querySelector('svg')
  const inDefs = el => el.closest('defs, marker, symbol, clipPath, mask, pattern')
  const rect = el => {
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, r: r.right, b: r.bottom }
  }
  const overlap = (a, b, pad = 1) => Math.min(a.r, b.r) - Math.max(a.x, b.x) > pad && Math.min(a.b, b.b) - Math.max(a.y, b.y) > pad
  const inside = (a, b, pad = 1) => a.x >= b.x - pad && a.y >= b.y - pad && a.r <= b.r + pad && a.b <= b.b + pad
  const at = b => `${Math.round(b.x + ox)},${Math.round(b.y + oy)}`

  const texts = [...root.querySelectorAll('text')]
    .filter(t => !inDefs(t) && t.textContent.trim())
    .map(t => ({ text: t.textContent.trim().replace(/\s+/g, ' '), box: rect(t) }))
  const rects = [...root.querySelectorAll('rect')]
    .filter(r => !inDefs(r))
    .map(r => ({ el: r, box: rect(r) }))
    .filter(({ box }) => (box.r - box.x) * (box.b - box.y) < w * h * 0.9)
  const isMask = ({ box }) => texts.some(t => inside(box, { x: t.box.x - 16, y: t.box.y - 10, r: t.box.r + 16, b: t.box.b + 10 }, 0))
  const boxes = rects.filter(r => !isMask(r))
  const masks = rects.filter(isMask)
  const name = box => {
    const label = texts.find(t => inside(t.box, box))
    return label ? `the box "${label.text}"` : `the box at ${at(box)}`
  }
  const lines = [...root.querySelectorAll('path, line, polyline')].filter(
    el => !inDefs(el) && getComputedStyle(el).stroke !== 'none' && (el.tagName !== 'path' || getComputedStyle(el).fill === 'none'),
  )
  const points = el => {
    const total = el.getTotalLength()
    const ctm = el.getScreenCTM()
    const out = []
    for (let d = 0; d <= total; d += 3) {
      const p = el.getPointAtLength(d)
      const q = new DOMPoint(p.x, p.y).matrixTransform(ctm)
      out.push({ x: q.x, y: q.y, d, total })
    }
    return out
  }
  const sampled = lines.map(el => ({ el, pts: points(el) }))
  const hidden = (el, p) =>
    masks.some(m => el.compareDocumentPosition(m.el) & Node.DOCUMENT_POSITION_FOLLOWING && p.x >= m.box.x && p.x <= m.box.r && p.y >= m.box.y && p.y <= m.box.b)
  const problems = []

  for (const t of texts) {
    if (t.box.x < -1 || t.box.y < -1 || t.box.r > w + 1 || t.box.b > h + 1) problems.push(`"${t.text}" at ${at(t.box)} runs off the picture`)
  }
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      if (overlap(texts[i].box, texts[j].box)) problems.push(`"${texts[i].text}" at ${at(texts[i].box)} overlaps "${texts[j].text}" at ${at(texts[j].box)}`)
    }
  }
  for (const t of texts) {
    const core = { x: t.box.x + 1, y: t.box.y + 2, r: t.box.r - 1, b: t.box.b - 2 }
    if (sampled.some(({ el, pts }) => pts.some(p => p.x > core.x && p.x < core.r && p.y > core.y && p.y < core.b && !hidden(el, p))))
      problems.push(`"${t.text}" at ${at(t.box)} sits on a line: move it clear of the line`)
  }
  for (const t of texts) {
    const crossed = boxes.find(b => overlap(t.box, b.box, 0.5) && !inside(t.box, b.box, 0.5))
    if (crossed) problems.push(`"${t.text}" at ${at(t.box)} crosses the edge of ${name(crossed.box)}`)
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i].box, boxes[j].box]
      if (overlap(a, b, 2) && !inside(a, b) && !inside(b, a)) problems.push(`${name(a)} and ${name(b)} overlap`)
    }
  }
  const area = b => (b.r - b.x) * (b.b - b.y)
  const isNode = b =>
    !boxes.some(o => o !== b && o.box !== b.box && inside(o.box, b.box)) &&
    texts.filter(t => inside(t.box, b.box)).reduce((sum, t) => sum + area(t.box), 0) >= area(b.box) * 0.08
  const labelled = boxes.filter(isNode)
  for (const { pts } of sampled) {
    const endsIn = labelled.filter(b => [pts[0], pts.at(-1)].some(p => p && p.x >= b.box.x - 4 && p.x <= b.box.r + 4 && p.y >= b.box.y - 4 && p.y <= b.box.b + 4))
    for (const b of labelled) {
      if (endsIn.includes(b)) continue
      const core = { x: b.box.x + 3, y: b.box.y + 3, r: b.box.r - 3, b: b.box.b - 3 }
      const hit = pts.find(p => p.x > core.x && p.x < core.r && p.y > core.y && p.y < core.b)
      if (hit) {
        problems.push(`a line runs through ${name(b.box)} near ${at(hit)}: route it around`)
        break
      }
    }
  }
  return [...new Set(problems)]
}
