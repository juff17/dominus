import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { boardFile } from './board.mjs'
import { RUNTIME, inParallel, launch, openBoard, serve, still } from './browser.mjs'
import { compare, isOff } from './compare.mjs'
import { boardCss, flagsOf } from './css.mjs'
import { BOARDS, CANVAS, DIST, REPORTS, SHOTS, areaFile } from './paths.mjs'
import { openStage } from './stage.mjs'

const [page, only = ''] = process.argv.slice(2)
if (!page) {
  console.error('usage: node canvas/capture.mjs <page> [part of a board id]')
  process.exit(2)
}
if (!existsSync(DIST)) throw new Error('Run node canvas/prepare.mjs first')

const def = (await import(pathToFileURL(areaFile(page)).href)).default
const all = def.sections.flatMap(section => section.boards.map(board => ({ ...board, section })))
const twice = all.find((b, i) => all.findIndex(x => x.id === b.id) !== i)
if (twice) throw new Error(`two boards are called ${twice.id}`)

const shots = join(SHOTS, page)
for (const dir of [join(BOARDS, 'img'), shots, REPORTS]) mkdirSync(dir, { recursive: true })
writeFileSync(join(BOARDS, 'app.css'), boardCss())
const serialize = readFileSync(join(CANVAS, 'serialize.js'), 'utf8')
const browser = await launch()
const app = await serve(DIST)
const boards = await serve(BOARDS, { '/support.js': RUNTIME })

const EXTENSION = { 'image/svg+xml': 'svg', 'image/jpeg': 'jpg' }
async function savePictures(stage, board, { html, images }) {
  let out = html
  for (const [i, src] of images.entries()) {
    const [type, data] = await stage.page.evaluate(async url => {
      const res = await fetch(url)
      const bytes = new Uint8Array(await res.arrayBuffer())
      return [res.headers.get('content-type') ?? 'image/png', btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''))]
    }, src)
    const name = `img/${def.prefix}-${board.id}-${i}.${EXTENSION[type.split(';')[0]] ?? 'png'}`
    writeFileSync(join(BOARDS, name), Buffer.from(data, 'base64'))
    out = out.replaceAll(`__IMG${i}__`, `./${name}`)
  }
  return out
}

async function capture(board) {
  const stage = await openStage({ browser, url: app.url, def, board })
  try {
    const options = { clip: board.clip ?? null, crop: board.crop ?? null, nth: board.nth, pad: board.pad ?? (board.clip ? 16 : 0), bg: board.bg, also: board.also, hover: board.hover }
    const got = await stage.page.evaluate(`(${serialize})(${JSON.stringify(options)})`)
    const clip = { x: Math.max(0, got.rect.x), y: Math.max(0, got.rect.y), width: got.rect.width, height: got.rect.height }
    const real = await stage.page.screenshot({ path: join(shots, `${board.id}.app.png`), clip, ...still })
    const html = await savePictures(stage, board, got)
    const background = got.bg && got.bg !== 'rgba(0, 0, 0, 0)' ? got.bg : 'var(--mantle)'
    const style = `width: ${got.w}px; height: ${got.h}px; --ds-vw: ${got.vw / 100}px; --ds-vh: ${got.vh / 100}px; background: ${background}`
    const body = `<div class="ds-root${flagsOf(got.vw, got.vh)}" data-code="${got.code ?? 'dominus'}" style="${style}">${html}</div>`
    const file = `${def.prefix}-${board.id}.dc.html`
    const text = boardFile({ title: `${def.name}: ${board.title}`, width: got.w, height: got.h, body })
    writeFileSync(join(BOARDS, file), text)
    const result = { id: board.id, file, isPart: !!board.clip, pad: got.pad, w: got.w, h: got.h, bytes: text.length, notes: [...stage.notes] }
    if (!existsSync(RUNTIME)) return { ...result, notes: [...result.notes, 'not compared: out/vendor/support.js is missing'] }
    const drawn = await openBoard(browser, boards.url, file, { width: got.w, height: got.h })
    const copy = await drawn.page.screenshot({ path: join(shots, `${board.id}.board.png`), clip: { x: got.pad, y: got.pad, width: got.rect.width, height: got.rect.height }, ...still })
    const diff = await compare(drawn.page, real, copy)
    await drawn.close()
    return { ...result, diff, notes: [...result.notes, ...drawn.problems] }
  } finally {
    await stage.close()
  }
}

const results = []
await inParallel(all.filter(b => b.id.toLowerCase().includes(only.toLowerCase())), Number(process.env.CANVAS_JOBS ?? 4), async board => {
  try {
    results.push(await capture(board))
  } catch (err) {
    results.push({ id: board.id, failed: err.message.split('\n').slice(0, 5).join(' | ') })
  }
})
await browser.close()
app.close()
boards.close()

const report = join(REPORTS, `${page}.json`)
const before = only && existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')) : []
const merged = all.map(b => results.find(r => r.id === b.id) ?? before.find(r => r.id === b.id)).filter(Boolean)
writeFileSync(report, JSON.stringify(merged, null, 1))

const bad = results.filter(r => r.failed || r.notes.length || (r.diff && isOff(r.diff)))
for (const r of merged.filter(x => results.includes(x))) {
  console.log(r.failed ? `FAILED ${r.id}: ${r.failed}` : `${bad.includes(r) ? 'CHECK ' : 'ok    '} ${r.id}  ${r.w}x${r.h}${r.diff ? `  ${r.diff.exact}% off, ${r.diff.blurred}% blurred` : ''}`)
  for (const note of r.notes ?? []) console.log(`         ${note.slice(0, 220)}`)
}
console.log(`${results.length} boards, ${bad.length} to look at`)
process.exit(bad.length ? 1 : 0)
