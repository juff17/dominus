import { boardFile, escaped, rootOf } from './board.mjs'

const MOST_WIDE = 4480
const MOST_HIGH = 7000
const MOST_BYTES = 900_000
const PAD = 60
const GAP = 70
const ROW_GAP = 90
const LEAST_WIDE = 340

const most = (items, of) => Math.max(...items.map(of))
const linesIn = (text, perChar, width) => Math.max(1, Math.ceil((text.length * perChar) / width))
const placed = row => {
  const width = Math.max(row.w, LEAST_WIDE)
  return { row, width, caption: 30 * linesIn(`00. ${row.board.title}`, 10.5, width) + 22 * linesIn(row.board.when ?? '', 8.2, width) + 16 }
}

function linesOf(items) {
  const lines = [[]]
  let x = 0
  for (const item of items) {
    if (x > 0 && x + item.width > MOST_WIDE) {
      lines.push([])
      x = 0
    }
    lines.at(-1).push(item)
    x += item.width + GAP
  }
  return lines
}

export function groupsOf(rows) {
  const groups = [[]]
  let high = 0, bytes = 0
  for (const line of linesOf(rows.map(placed))) {
    const tall = most(line, i => i.caption) + most(line, i => i.row.h) + ROW_GAP
    const size = line.reduce((sum, i) => sum + i.row.bytes, 0)
    if (high > 0 && (high + tall > MOST_HIGH || bytes + size > MOST_BYTES)) {
      groups.push([])
      high = bytes = 0
    }
    groups.at(-1).push(line)
    high += tall
    bytes += size
  }
  return groups
}

const alone = (html, n) => html.replace(/ name="([^"]*)"/g, (_, name) => ` name="${name}-${n}"`).replace(/xterm-dom-renderer-owner-(\d+)/g, (_, owner) => `xterm-dom-renderer-owner-${owner}-${n}`)

const panel = ({ row, width }, { x, y, caption }, html) =>
  `<section data-panel="${row.id}" style="position: absolute; left: ${x}px; top: ${y}px; width: ${width}px"><div style="height: ${caption}px; display: flex; flex-direction: column; justify-content: flex-end; padding-bottom: 16px"><h2 style="margin: 0; font-size: 20px; line-height: 30px; font-weight: 600">${row.n}. ${escaped(row.board.title)}</h2><p style="margin: 0; font-size: 15px; line-height: 22px; color: var(--subtext0)">${escaped(row.board.when ?? '')}</p></div>${alone(rootOf(html), row.n)}</section>`

export function drawSheet(lines, title, htmlOf) {
  const spots = []
  let y = PAD, width = 0, inside = ''
  for (const line of lines) {
    const caption = most(line, i => i.caption)
    let x = PAD
    for (const item of line) {
      const { row } = item
      inside += panel(item, { x, y, caption }, htmlOf(row))
      spots.push({ id: row.id, x: x + row.pad, y: y + caption + row.pad, width: row.w - 2 * row.pad, height: row.h - 2 * row.pad })
      x += item.width + GAP
    }
    width = Math.max(width, x - GAP + PAD)
    y += caption + most(line, i => i.row.h) + ROW_GAP
  }
  const height = y - ROW_GAP + PAD
  const body = `<div data-code="dominus" style="position: relative; overflow: hidden; width: ${width}px; height: ${height}px; background: #262b2a; color: var(--text); font: 13px/18px var(--font-ui); color-scheme: dark">${inside}</div>`
  return { width, height, spots, text: boardFile({ title, width, height, body }) }
}
