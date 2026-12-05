// Draws a hand-written SVG diagram to a PNG with Chrome, and measures its
// layout in the same page: labels that overlap each other, sit on a line,
// cross the edge of a box or run off the picture, boxes that overlap, and
// lines that run through a box they don't start or end at. The mod returns
// the problems to the agent, as it returns Mermaid's parse errors.
//
//   node svg-render.mjs <in.svg> <out.png> <chrome>
//
// Prints one JSON line: { width, height, problems }. Exits 1 with the reason
// on stderr when the SVG can't be drawn at all.

import { readFileSync } from 'node:fs'
import puppeteer from 'puppeteer-core'

const [input, output, chrome] = process.argv.slice(2)
// The PNG's longer side, the most the pane takes, so zooming stays sharp.
const MAX_SIDE = 2048
const MAX_PROBLEMS = 12

const fail = message => {
  process.stderr.write(`Error: ${message}\n`)
  process.exit(1)
}

const svg = readFileSync(input, 'utf8').trim()
if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(svg)) fail('the source must be one <svg> element')
if (/<script|<foreignObject|\son\w+\s*=/i.test(svg)) fail('no <script>, <foreignObject> or on* handlers: draw with shapes and text only')
if (/(?:href|src)\s*=\s*["'](?:https?:|file:|\/\/)/i.test(svg)) fail('no outside links or images: everything must be inside the SVG')
const viewBox = svg.match(/viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/)
if (!viewBox) fail('the <svg> needs a viewBox="0 0 W H"')
const [w, h] = [Number(viewBox[3]), Number(viewBox[4])]
if (!(w > 0 && h > 0)) fail('the viewBox needs a width and height above 0')
const scale = Math.min(4, MAX_SIDE / Math.max(w, h))

// The checks above read the source as text, which an entity, a space or a
// CSS @import gets past, and an HTML iframe can ride in a <desc>. This
// Chrome runs outside the agent's sandbox, so the page itself fetches
// nothing and runs no script of the SVG's: a CSP says so, and every request
// but the page's own is turned away.
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"

const browser = await puppeteer.launch({ executablePath: chrome, headless: true })
try {
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  page.on('request', r => (/^(data|about):/.test(r.url()) ? r.continue() : r.abort()))
  await page.setViewport({ width: Math.ceil(w), height: Math.ceil(h), deviceScaleFactor: scale })
  const parseError = await page.evaluate(source => {
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
    return doc.querySelector('parsererror')?.textContent ?? ''
  }, svg)
  if (parseError) fail(`the SVG doesn't parse: ${parseError.split('\n').slice(0, 2).join(' ')}`)
  // Drawn at the viewBox's own size, so page pixels are its units.
  const sized = svg.replace(/<svg(\s|>)/, `<svg style="display:block;width:${w}px;height:${h}px"$1`)
  await page.setContent(`<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"></head><body style="margin:0;background:transparent">${sized}</body></html>`)
  await page.evaluate(() => document.fonts.ready)
  const problems = await page.evaluate(measure, { w, h, ox: Number(viewBox[1]), oy: Number(viewBox[2]) })
  await page.screenshot({ path: output, omitBackground: true })
  process.stdout.write(`${JSON.stringify({ width: Math.round(w * scale), height: Math.round(h * scale), problems: problems.slice(0, MAX_PROBLEMS) })}\n`)
} finally {
  await browser.close()
}

// Runs in the page. Every box is in viewBox units, rounded for the messages.
function measure({ w, h, ox, oy }) {
  const root = document.querySelector('svg')
  const inDefs = el => el.closest('defs, marker, symbol, clipPath, mask, pattern')
  const rect = el => {
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, r: r.right, b: r.bottom }
  }
  const overlap = (a, b, pad = 1) => Math.min(a.r, b.r) - Math.max(a.x, b.x) > pad && Math.min(a.b, b.b) - Math.max(a.y, b.y) > pad
  const inside = (a, b, pad = 1) => a.x >= b.x - pad && a.y >= b.y - pad && a.r <= b.r + pad && a.b <= b.b + pad
  // Page pixels from the viewBox's corner: its own origin added back, so a
  // position reads in the units the SVG was written in.
  const at = b => `${Math.round(b.x + ox)},${Math.round(b.y + oy)}`

  const texts = [...root.querySelectorAll('text')]
    .filter(t => !inDefs(t) && t.textContent.trim())
    .map(t => ({ text: t.textContent.trim().replace(/\s+/g, ' '), box: rect(t) }))
  // Boxes: rects, less the background and the masks: a rect drawn behind
  // one label to hide the line under it.
  const rects = [...root.querySelectorAll('rect')]
    .filter(r => !inDefs(r))
    .map(r => ({ el: r, box: rect(r) }))
    .filter(({ box }) => (box.r - box.x) * (box.b - box.y) < w * h * 0.9)
  const isMask = ({ box }) => texts.some(t => inside(box, { x: t.box.x - 16, y: t.box.y - 10, r: t.box.r + 16, b: t.box.b + 10 }, 0))
  const boxes = rects.filter(r => !isMask(r))
  const masks = rects.filter(isMask)
  // A box is named by the first label inside it, so the agent can find it.
  const name = box => {
    const label = texts.find(t => inside(t.box, box))
    return label ? `the box "${label.text}"` : `the box at ${at(box)}`
  }
  const lines = [...root.querySelectorAll('path, line, polyline')]
    .filter(el => !inDefs(el) && getComputedStyle(el).stroke !== 'none' && (el.tagName !== 'path' || getComputedStyle(el).fill === 'none'))
  // Points every 3 units along each line, in page pixels.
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
  // A mask drawn after a line hides it: the label over it reads cleanly.
  const hidden = (el, p) => masks.some(m => el.compareDocumentPosition(m.el) & Node.DOCUMENT_POSITION_FOLLOWING && p.x >= m.box.x && p.x <= m.box.r && p.y >= m.box.y && p.y <= m.box.b)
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
    if (sampled.some(({ el, pts }) => pts.some(p => p.x > core.x && p.x < core.r && p.y > core.y && p.y < core.b && !hidden(el, p)))) problems.push(`"${t.text}" at ${at(t.box)} sits on a line: move it clear of the line`)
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
  // A line may start and end inside boxes. It may not pass through a node
  // on the way: a box its own text mostly fills. Panels and frames (a group,
  // a lane, a branch round some messages) are mostly empty, and lines cross
  // them by design.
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
