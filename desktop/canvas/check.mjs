import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RUNTIME, inParallel, launch, openBoard, serve, still } from './browser.mjs'
import { compare, isOff } from './compare.mjs'
import { PROJECT, SHEETS, SHOTS } from './paths.mjs'

if (!existsSync(RUNTIME)) throw new Error('out/vendor/support.js is missing: the README says where to get it')
const only = process.argv[2]
const { boards } = JSON.parse(readFileSync(join(PROJECT, 'canvas.json'), 'utf8'))
const sheets = new Map(JSON.parse(readFileSync(SHEETS, 'utf8')).map(s => [s.file, s]))
const shots = join(SHOTS, 'canvas')
mkdirSync(shots, { recursive: true })
const browser = await launch()
const site = await serve(PROJECT, { '/support.js': RUNTIME })
let panels = 0
const wrong = []

await inParallel(Object.entries(boards).filter(([, b]) => !only || b.page === only), Number(process.env.CANVAS_JOBS ?? 8), async ([file, b]) => {
  const { page, problems, close } = await openBoard(browser, site.url, file, { width: b.w, height: b.h })
  await page.screenshot({ path: join(shots, file.replace('.dc.html', '.png')), ...still })
  const sheet = sheets.get(file)
  for (const { id, ...clip } of sheet?.spots ?? []) {
    panels++
    const diff = await compare(page, readFileSync(join(SHOTS, sheet.page, `${id}.app.png`)), await page.screenshot({ clip, ...still }))
    if (isOff(diff)) wrong.push(`${file} ${id}: ${diff.exact}% off, ${diff.blurred}% blurred`)
  }
  wrong.push(...problems.map(p => `${file}: ${p}`))
  await close()
})
await browser.close()
site.close()
for (const line of wrong) console.error(line)
console.log(`${panels} panels on sheets compared with the app, ${wrong.length} to look at`)
process.exit(wrong.length ? 1 : 0)
