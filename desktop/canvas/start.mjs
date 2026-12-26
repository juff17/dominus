import { boardFile, escaped } from './board.mjs'

const WIDTH = 1440
const CHARS_A_LINE = 72

const card = (url, { id, name, count, sections }) =>
  `<a href="${url}#page-${id}" style="display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; border: 1px solid var(--raised); border-radius: var(--radius-lg); background: var(--panel)"><span style="display: flex; align-items: center; gap: 8px"><b style="font-size: var(--text-lg); line-height: 21px; font-weight: 600">${escaped(name)}</b><span class="pill">${count}</span></span><span class="sub" style="font-size: var(--text-sm); line-height: 18px">${escaped(sections.join(', '))}</span></a>`

const group = (url, name, pages) =>
  `<section style="display: flex; flex-direction: column; gap: 10px"><h2>${name}</h2><div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; align-items: start">${pages.map(p => card(url, p)).join('')}</div></section>`

const help = from => [
  ['One page per part of the app', 'Pick a page from the list of pages. Each page runs top to bottom through that part, one flow at a time.'],
  ['One panel per state', 'Each flow starts with its base screen. The sheet beside it shows every other state, numbered, with what brings it about: first the steps, then everything that can go wrong. The note on the left names the files that draw it.'],
  ['Captured from the app', `Every panel is the app’s own markup and stylesheet, taken from ${from} with made-up data. Nothing is redrawn by hand.`],
  ['Designing something new', 'Start with Foundations and Components. Copy the nearest panel here and change it. Every class name is the app’s own, so what you design is what you build.'],
]

function heightOf(groups) {
  const rowHeight = row => 55 + 18 * Math.max(...row.map(p => Math.ceil(p.sections.join(', ').length / CHARS_A_LINE)))
  const rows = pages => Array.from({ length: Math.ceil(pages.length / 3) }, (_, i) => pages.slice(i * 3, i * 3 + 3))
  return groups.reduce((sum, [, pages]) => sum + 70 + rows(pages).reduce((all, row) => all + rowHeight(row) + 12, 0), 330)
}

export function startBoard({ url, from, pages }) {
  const groups = Object.entries(Object.groupBy(pages, p => p.group))
  const total = pages.reduce((sum, p) => sum + p.count, 0).toLocaleString('en-US')
  const height = heightOf(groups)
  const lead = `<header style="display: flex; flex-direction: column; gap: 8px"><h1 style="font-size: 32px; line-height: 40px">Dominus, as it is today</h1><p style="margin: 0; max-width: 820px; font-size: var(--text-lg); line-height: 23px; color: var(--soft)">Every screen, state, message and component in the desktop app: ${total} panels on ${pages.length} pages.</p></header>`
  const notes = `<section style="display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 24px">${help(from).map(([title, text]) => `<div style="display: flex; flex-direction: column; gap: 4px"><b style="font-size: var(--text-md); line-height: 20px; font-weight: 600">${title}</b><span style="font-size: var(--text-md); line-height: 19px; color: var(--soft)">${escaped(text)}</span></div>`).join('')}</section>`
  const body = `<div class="ds-root" data-code="dominus" style="width: ${WIDTH}px; height: ${height}px; background: var(--bg)"><div style="padding: 48px 56px; display: flex; flex-direction: column; gap: 34px">${lead}${notes}${groups.map(([name, list]) => group(url, name, list)).join('')}</div></div>`
  return { width: WIDTH, height, text: boardFile({ title: 'Start here', width: WIDTH, height, body }) }
}
