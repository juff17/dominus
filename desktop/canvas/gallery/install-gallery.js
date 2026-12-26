const COLOR = { 30: 'surface1', 31: 'red', 32: 'green', 33: 'yellow', 34: 'blue', 35: 'rose', 36: 'patina', 37: 'subtext1', 90: 'overlay0', 91: 'red', 92: 'green', 93: 'yellow', 94: 'blue', 95: 'rose', 96: 'patina', 97: 'subtext0' }
const css = getComputedStyle(document.documentElement)
const NAMES = Object.fromEntries(['patina', 'green', 'red', 'overlay2', 'subtext0', 'text', 'peach'].map(n => [css.getPropertyValue(`--${n}`).trim(), n]))
const hex = n => `#${n.map(x => Number(x).toString(16).padStart(2, '0')).join('')}`

function sgr(look, codes) {
  const c = codes.split(/[;:]/).filter(x => x !== '').map(Number)
  if (!c.length) c.push(0)
  for (let i = 0; i < c.length; i++) {
    if (c[i] === 0) look = {}
    else if (c[i] === 1) look = { ...look, bold: true }
    else if (c[i] === 2) look = { ...look, dim: true }
    else if (c[i] === 22) look = { ...look, bold: false, dim: false }
    else if (c[i] === 4) look = { ...look, line: true }
    else if (c[i] === 24) look = { ...look, line: false }
    else if (c[i] === 39) look = { ...look, color: '' }
    else if (c[i] === 38 && c[i + 1] === 2) {
      const h = hex(c.slice(i + 2, i + 5))
      look = { ...look, color: NAMES[h] ? `var(--${NAMES[h]})` : h }
      i += 4
    } else if (COLOR[c[i]]) look = { ...look, color: `var(--${COLOR[c[i]]})` }
  }
  return look
}

const el = (tag, style, text = '') => Object.assign(document.createElement(tag), { style, textContent: text })

function draw(id, screen) {
  const frame = el('div', 'box-sizing: border-box; width: 100%; height: 100vh; display: flex; flex-direction: column; background: var(--crust); border: 1px solid var(--surface1); border-radius: 10px; overflow: hidden')
  const bar = el('div', 'box-sizing: border-box; height: 36px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; background: var(--mantle); border-bottom: 1px solid var(--surface0); color: var(--subtext0); font: 500 12.5px var(--font-mono)', /^Get(-|$)/.test(id) ? 'curl … | bash' : './install.sh')
  const body = el('div', 'position: relative; margin: 16px 20px; color: var(--text); font-family: var(--font-mono); font-size: 12.5px; line-height: 20px; font-weight: 400; font-variant-ligatures: none')
  let look = {}
  for (const line of screen.lines) {
    const row = el('div', 'height: 20px; white-space: pre')
    for (const part of line.split(/(\x1b\[[\d;:]*m)/)) {
      if (!part) continue
      if (part.startsWith('\x1b')) { look = sgr(look, part.slice(2, -1)); continue }
      const style = [look.color && `color: ${look.color}`, look.bold && 'font-weight: 700', look.dim && 'opacity: .6', look.line && 'text-decoration: underline'].filter(Boolean).join('; ')
      row.append(style ? el('span', style, part) : part)
    }
    body.append(row)
  }
  if (screen.cursor) body.append(el('div', `position: absolute; left: ${screen.cursor[0] * 7.5}px; top: ${screen.cursor[1] * 20 + 1}px; width: 7.5px; height: 18px; background: var(--patina)`))
  frame.append(bar, body)
  document.body.append(frame)
}

const id = location.hash.slice(1)
fetch('./install-gallery.json').then(r => r.json()).then(all => draw(id, all[id]))
