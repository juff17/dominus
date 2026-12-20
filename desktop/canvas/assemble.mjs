import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { boardCss } from './css.mjs'
import { PAGES } from './pages.mjs'
import { BOARDS, PROJECT, REPO, REPORTS, SHEETS, UPLOAD, areaFile } from './paths.mjs'
import { drawSheet, groupsOf } from './sheets.mjs'
import { startBoard } from './start.mjs'

const URL_OF_CANVAS = 'https://claude.ai/artifact/5Z3YhJdxjDvq1FJ23EQ1Wj'
const CREATED = { v: 1, at: '2026-11-27T12:00:00Z' }
const MOST_FILES = 512
const MOST_PAGES = 40
const NOTE_WIDTH = 640
const BOARDS_FROM = 760
const GALLERY_COLUMNS = 4

rmSync(UPLOAD, { recursive: true, force: true })
mkdirSync(join(PROJECT, 'img'), { recursive: true })
const save = (file, text) => writeFileSync(join(PROJECT, file), text)
const isWhole = row => row.w >= 1200 && row.h >= 700
const slug = id => id.replace(/[^A-Za-z0-9]+/g, '-')
const noteId = (...parts) => parts.join('-').slice(0, 40)

const htmlOf = row =>
  readFileSync(join(BOARDS, row.file), 'utf8').replace(/\.\/(img\/[\w.-]+)/g, (_, file) => {
    const name = `img/${createHash('sha256').update(readFileSync(join(BOARDS, file))).digest('hex').slice(0, 10)}${extname(file)}`
    copyFileSync(join(BOARDS, file), join(PROJECT, name))
    return `./${name}`
  })

const boards = {}, notes = {}, order = [], noteOrder = [], listing = [], sheets = [], missing = []
const addNote = (id, note) => {
  notes[id] = note
  noteOrder.push(id)
}

function boardsOf(page, def, section, rows) {
  const isGallery = def.entry === 'gallery.html'
  const base = isGallery ? rows : rows.filter(isWhole).slice(0, 1)
  const rest = rows.filter(r => !base.includes(r))
  const numbered = [...base, ...rest]
  numbered.forEach((row, i) => {
    row.n = i + 1
  })
  const own = base.map(row => {
    save(row.file, htmlOf(row))
    return { file: row.file, w: row.w, h: row.h, title: `${row.n}. ${row.board.title}` }
  })
  const groups = rest.length ? groupsOf(rest) : []
  const shared = groups.map((lines, i) => {
    const sheet = drawSheet(lines, `${def.name}: ${section.title}`, htmlOf)
    const file = `${def.prefix}-${slug(section.id)}-States${groups.length > 1 ? `-${i + 1}` : ''}.dc.html`
    const [first, last] = [lines[0][0].row.n, lines.at(-1).at(-1).row.n]
    save(file, sheet.text)
    sheets.push({ page, file, spots: sheet.spots })
    return { file, w: sheet.width, h: sheet.height, title: `${section.title}: ${first === last ? `state ${first}` : `states ${first} to ${last}`}` }
  })
  const lead = base[0] && !isGallery ? `1. ${base[0].board.title}. ${base[0].board.when ?? ''}` : ''
  return { drawn: [...own, ...shared], text: [section.about, lead, `Code: ${(section.code ?? []).join(', ')}`].filter(Boolean).join('\n\n'), columns: isGallery ? GALLERY_COLUMNS : Infinity }
}

function place(page, section, { drawn, text, columns }, y) {
  addNote(noteId(page, section.id, 't'), { x: 0, y, text: section.title, kind: 'title1', maxW: 7000, page })
  const top = y + 260
  addNote(noteId(page, section.id, 'n'), { x: 0, y: top, w: NOTE_WIDTH, text, size: 'l', fill: 'gray', page })
  let x = BOARDS_FROM, rowTop = top, tall = 0
  drawn.forEach(({ file, w, h, title }, i) => {
    if (i > 0 && i % columns === 0) {
      rowTop += tall + 160
      x = BOARDS_FROM
      tall = 0
    }
    boards[file] = { x, y: rowTop, w, h, title, page }
    order.push(file)
    x += w + 120
    tall = Math.max(tall, h)
  })
  return Math.max(rowTop + tall, top + 860) + 340
}

for (const [page, group] of PAGES) {
  const report = join(REPORTS, `${page}.json`)
  if (!existsSync(report)) {
    missing.push(`${page}: not captured yet`)
    continue
  }
  const def = (await import(pathToFileURL(areaFile(page)).href)).default
  const captured = new Map(JSON.parse(readFileSync(report, 'utf8')).map(r => [r.id, r]))
  let y = 0, count = 0
  for (const section of def.sections) {
    const rows = section.boards.map(board => ({ id: board.id, ...captured.get(board.id), board }))
    missing.push(...rows.filter(r => !r.file).map(r => `${page}: ${r.id} has no board`))
    const ready = rows.filter(r => r.file)
    if (!ready.length) continue
    count += ready.length
    y = place(page, section, boardsOf(page, def, section, ready), y)
  }
  listing.push({ id: page, name: def.name, group, count, sections: def.sections.map(s => s.title) })
}

const commit = execFileSync('git', ['log', '-1', '--format=%h', '--', 'desktop/src', 'backend', 'theme'], { cwd: REPO, encoding: 'utf8' }).trim()
const version = readFileSync(join(REPO, 'VERSION'), 'utf8').trim()
const start = startBoard({ url: URL_OF_CANVAS, from: `version ${version} (${commit})`, pages: listing })
save('Main.dc.html', start.text)
boards['Main.dc.html'] = { x: 0, y: 0, w: start.width, h: start.height, title: 'Start here', page: 'start' }
const pages = [{ id: 'start', name: 'Start here' }, ...listing.map(({ id, name }) => ({ id, name }))]
save('canvas.json', JSON.stringify({ v: 3, createdOnFiles: CREATED, title: 'Dominus', launch: { view: 'canvas', page: 'start' }, pages, boards, order: ['Main.dc.html', ...order], notes, noteOrder, designSystems: [] }, null, 1))
save('app.css', boardCss())
writeFileSync(SHEETS, JSON.stringify(sheets))

const files = readdirSync(PROJECT, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).length
if (files > MOST_FILES) missing.push(`${files} files, and a canvas holds ${MOST_FILES}`)
if (pages.length > MOST_PAGES) missing.push(`${pages.length} pages, and a canvas holds ${MOST_PAGES}`)
console.log(`${pages.length} pages, ${listing.reduce((sum, p) => sum + p.count, 0)} panels, ${order.length + 1} boards, ${files} files in ${PROJECT}`)
for (const line of missing) console.error(line)
process.exit(missing.length ? 1 : 0)
